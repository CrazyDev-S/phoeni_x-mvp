//! A proxy for other sites' pages, set as the SmartProxy extension sets one:
//! HTTP, HTTPS, SOCKS4 or SOCKS5, signed in with a username and password when
//! it asks. A webview takes only an `http://` or `socks5://` address, and never
//! a sign-in, so a proxied page is pointed at a relay on 127.0.0.1 here, and
//! the relay goes through the proxy.
//!
//! The relay goes through whichever proxy is set now. Setting another cuts the
//! lines open through the old one, so a page takes the new route at once,
//! without being opened again.
//!
//! It answers only what a browser asks of a proxy (a tunnel, or a plain
//! request with its whole address), so a web page that finds its port can make
//! nothing of it.

use std::{
    io,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{watch, OnceCell},
    time::timeout,
};

/// How long a proxy has to answer.
const PATIENCE: Duration = Duration::from_secs(15);
/// The most a request's or an answer's head may hold.
const HEAD_MOST: usize = 32 * 1024;
/// Says, as plain text, the address it was asked from.
const ADDRESS_CHECK: &[u8] = b"GET http://api.ipify.org/ HTTP/1.0\r\nHost: api.ipify.org\r\n\r\n";

/// SmartProxy's four kinds of proxy, named as it names them.
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum Protocol {
    Http,
    Https,
    Socks4,
    Socks5,
}

/// One proxy server, as SmartProxy lists it. Its name stays with the portal.
#[derive(Clone, Deserialize, PartialEq, Eq)]
pub struct Upstream {
    protocol: Protocol,
    host: String,
    port: u16,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

/// The relay, and the proxy it goes through now.
pub struct Relay {
    through: watch::Sender<Option<Arc<Upstream>>>,
    port: OnceCell<u16>,
}

impl Default for Relay {
    fn default() -> Self {
        Self {
            through: watch::channel(None).0,
            port: OnceCell::new(),
        }
    }
}

impl Relay {
    /// Go through this proxy from now on. With none, the relay refuses pages.
    /// The same one again changes nothing: another page opening through it
    /// must not cut the lines of those already open.
    pub fn set(&self, upstream: Option<Upstream>) {
        self.through.send_if_modified(|now| {
            if now.as_deref() == upstream.as_ref() {
                return false;
            }
            *now = upstream.map(Arc::new);
            true
        });
    }

    /// The relay's address, for a webview's proxy. It starts on first use.
    pub async fn address(&self) -> Result<String, String> {
        let port = self
            .port
            .get_or_try_init(|| async move {
                let listener = bind().await?;
                let port = listener.local_addr()?.port();
                tauri::async_runtime::spawn(serve(listener, self.through.subscribe()));
                Ok::<u16, io::Error>(port)
            })
            .await
            .map_err(|e| format!("The proxy relay did not start: {e}"))?;
        Ok(format!("http://127.0.0.1:{port}"))
    }
}

/// A webview on macOS takes a proxy only from macOS 14, with a build feature
/// this app leaves off, and otherwise ignores it without a word. Better to say so.
pub fn supported() -> Result<(), String> {
    if cfg!(target_os = "macos") {
        Err("A proxy works in the Windows and Linux app, not yet on a Mac.".into())
    } else {
        Ok(())
    }
}

/// Pages open through the relay go through this proxy from now on; none
/// leaves them without a way out until they are opened again, directly.
#[tauri::command]
pub fn proxy_use(server: Option<Upstream>, relay: State<'_, Relay>) -> Result<(), String> {
    if server.is_some() {
        supported()?;
    }
    relay.set(server);
    Ok(())
}

/// The address sites see through this proxy, and how long asking took.
#[tauri::command]
pub async fn proxy_test(server: Upstream) -> Result<Value, String> {
    let started = Instant::now();
    let ask = Ask::read(ADDRESS_CHECK).ok_or("The address check is malformed")?;
    let asked = timeout(PATIENCE, async {
        let (line, _) = open(&server, &ask).await?;
        let mut answer = Vec::new();
        line.take(4096).read_to_end(&mut answer).await?;
        Ok::<Vec<u8>, io::Error>(answer)
    })
    .await;
    let answer = match asked {
        Ok(Ok(answer)) => answer,
        Ok(Err(e)) => return Err(e.to_string()),
        Err(_) => return Err(late()),
    };
    let text = String::from_utf8_lossy(&answer);
    let (head, body) = text.split_once("\r\n\r\n").ok_or("The proxy closed the line early")?;
    let status = head.lines().next().unwrap_or("");
    if !status.split_whitespace().nth(1).is_some_and(|code| code.starts_with('2')) {
        return Err(format!("The proxy answered: {status}"));
    }
    let ip = body.trim();
    if ip.parse::<IpAddr>().is_err() {
        return Err("The address check answered something else through this proxy".into());
    }
    Ok(json!({ "ip": ip, "ms": started.elapsed().as_millis() as u64 }))
}

#[cfg(windows)]
async fn bind() -> io::Result<TcpListener> {
    // Below the layers some VPNs add to every program (see winsock.rs).
    TcpListener::from_std(crate::winsock::listen_here(0)?)
}

#[cfg(not(windows))]
async fn bind() -> io::Result<TcpListener> {
    TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await
}

async fn serve(listener: TcpListener, through: watch::Receiver<Option<Arc<Upstream>>>) {
    loop {
        match listener.accept().await {
            Ok((page, _)) => {
                tauri::async_runtime::spawn(relay(page, through.clone()));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
}

/// One line from a page, through the proxy set now, until either side closes
/// it or the proxy changes.
async fn relay(mut page: TcpStream, mut through: watch::Receiver<Option<Arc<Upstream>>>) {
    let upstream = through.borrow_and_update().as_ref().map(Arc::clone);
    let Some(upstream) = upstream else {
        return;
    };
    tokio::select! {
        _ = carry(&mut page, &upstream) => {}
        _ = through.changed() => {}
    }
}

async fn carry(page: &mut TcpStream, upstream: &Upstream) -> io::Result<()> {
    let (head, early) = read_head(page).await?;
    let Some(ask) = Ask::read(&head) else {
        return page
            .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
    };
    let (mut line, extra) = match timeout(PATIENCE, open(upstream, &ask)).await {
        Ok(Ok(opened)) => opened,
        Ok(Err(e)) => return refuse(page, &e.to_string()).await,
        Err(_) => return refuse(page, &late()).await,
    };
    if ask.plain.is_none() {
        page.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    }
    page.write_all(&extra).await?;
    line.write_all(&early).await?;
    tokio::io::copy_bidirectional(page, &mut line).await?;
    Ok(())
}

/// A plain request shows this; a tunnel's page shows the browser's own error.
async fn refuse(page: &mut TcpStream, why: &str) -> io::Result<()> {
    let body = format!("The proxy failed: {why}\n");
    let answer = format!(
        "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    page.write_all(answer.as_bytes()).await
}

fn late() -> String {
    format!("The proxy did not answer within {} seconds", PATIENCE.as_secs())
}

/// What a page asked of its proxy.
struct Ask {
    host: String,
    port: u16,
    /// A plain `http://` request, rather than a tunnel.
    plain: Option<Plain>,
}

struct Plain {
    method: String,
    /// The whole address, as a proxy is asked.
    target: String,
    /// The path alone, as a site is asked.
    path: String,
    version: String,
    /// Every header line but those meant for this hop only, each with its CRLF.
    headers: String,
}

impl Plain {
    /// The request again, for `target`. One request a line: an answer ends
    /// when the line closes, so no later request lands on the wrong site.
    fn head(&self, target: &str, extra: &str) -> String {
        format!(
            "{} {target} {}\r\n{}{extra}Connection: close\r\n\r\n",
            self.method, self.version, self.headers
        )
    }
}

impl Ask {
    fn read(head: &[u8]) -> Option<Ask> {
        let text = std::str::from_utf8(head).ok()?;
        let mut lines = text.split("\r\n");
        let mut first = lines.next()?.split(' ');
        let (method, target, version) = (first.next()?, first.next()?, first.next()?);
        if method.eq_ignore_ascii_case("CONNECT") {
            let (host, port) = split_address(target, 443)?;
            return Some(Ask { host, port, plain: None });
        }
        let rest = target
            .strip_prefix("http://")
            .or_else(|| target.strip_prefix("HTTP://"))?;
        let (address, path) = match rest.find('/') {
            Some(at) => (&rest[..at], &rest[at..]),
            None => (rest, "/"),
        };
        let (host, port) = split_address(address, 80)?;
        let headers = lines
            .take_while(|line| !line.is_empty())
            .filter(|line| !for_this_hop(line))
            .map(|line| format!("{line}\r\n"))
            .collect();
        let plain = Plain {
            method: method.to_string(),
            target: target.to_string(),
            path: path.to_string(),
            version: version.to_string(),
            headers,
        };
        Some(Ask { host, port, plain: Some(plain) })
    }
}

fn for_this_hop(line: &str) -> bool {
    let name = line.split(':').next().unwrap_or("").trim();
    ["connection", "keep-alive", "proxy-connection", "proxy-authorization"]
        .iter()
        .any(|hop| name.eq_ignore_ascii_case(hop))
}

/// "host:port", "[v6]:port", or a host alone, at `default`.
fn split_address(text: &str, default: u16) -> Option<(String, u16)> {
    let (host, port) = if let Some(rest) = text.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        match after.strip_prefix(':') {
            Some(port) => (host, port.parse::<u16>().ok()?),
            None if after.is_empty() => (host, default),
            None => return None,
        }
    } else {
        match text.rsplit_once(':') {
            Some((host, port)) => (host, port.parse::<u16>().ok()?),
            None => (text, default),
        }
    };
    (!host.is_empty()).then(|| (host.to_string(), port))
}

/// "host:port", with brackets around an IPv6 host.
fn address(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

/// Read up to the blank line that ends a head. Gives the head, and whatever
/// came after it in the same reads.
async fn read_head<R: AsyncRead + Unpin + ?Sized>(from: &mut R) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut read = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    loop {
        let count = from.read(&mut chunk).await?;
        if count == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "The line closed early"));
        }
        let looked = read.len().saturating_sub(3);
        read.extend_from_slice(&chunk[..count]);
        if let Some(at) = read[looked..].windows(4).position(|four| four == b"\r\n\r\n") {
            let rest = read.split_off(looked + at + 4);
            return Ok((read, rest));
        }
        if read.len() > HEAD_MOST {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "The head is too long"));
        }
    }
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// A line to the proxy: plain TCP, or TLS for an HTTPS proxy.
type Line = Box<dyn Io>;

/// A line to what the page asked for, through the proxy. A plain request has
/// been sent on it; a tunnel comes with whatever the proxy sent past its answer.
async fn open(up: &Upstream, ask: &Ask) -> io::Result<(Line, Vec<u8>)> {
    let mut line = reach_proxy(up).await?;
    let http = matches!(up.protocol, Protocol::Http | Protocol::Https);
    if let (true, Some(plain)) = (http, &ask.plain) {
        // An HTTP proxy takes a plain request whole, its address included.
        let head = plain.head(&plain.target, &sign_in_header(up));
        line.write_all(head.as_bytes()).await?;
        return Ok((line, Vec::new()));
    }
    let extra = match up.protocol {
        Protocol::Http | Protocol::Https => http_tunnel(&mut line, up, &ask.host, ask.port).await?,
        Protocol::Socks5 => {
            socks5(&mut line, up, &ask.host, ask.port).await?;
            Vec::new()
        }
        Protocol::Socks4 => {
            socks4(&mut line, up, &ask.host, ask.port).await?;
            Vec::new()
        }
    };
    if let Some(plain) = &ask.plain {
        // Through a tunnel, the site is asked as it would be without a proxy.
        line.write_all(plain.head(&plain.path, "").as_bytes()).await?;
    }
    Ok((line, extra))
}

async fn reach_proxy(up: &Upstream) -> io::Result<Line> {
    let at = address(&up.host, up.port);
    let tcp = connect(&up.host, up.port)
        .await
        .map_err(|e| io::Error::new(e.kind(), format!("Can't reach the proxy at {at}: {e}")))?;
    if up.protocol != Protocol::Https {
        return Ok(Box::new(tcp));
    }
    let tls = tokio_native_tls::native_tls::TlsConnector::new().map_err(io::Error::other)?;
    let secure = tokio_native_tls::TlsConnector::from(tls)
        .connect(&up.host, tcp)
        .await
        .map_err(|e| io::Error::other(format!("The secure line to the proxy at {at} failed: {e}")))?;
    Ok(Box::new(secure))
}

/// A TCP line to the first of the host's addresses that answers.
async fn connect(host: &str, port: u16) -> io::Result<TcpStream> {
    let mut last = io::Error::new(io::ErrorKind::NotFound, "it has no address");
    for at in tokio::net::lookup_host((host, port)).await? {
        match tcp(at).await {
            Ok(line) => return Ok(line),
            Err(e) => last = e,
        }
    }
    Err(last)
}

#[cfg(windows)]
async fn tcp(at: SocketAddr) -> io::Result<TcpStream> {
    // Below the layers some VPNs add to every program (see winsock.rs).
    let socket = tokio::net::TcpSocket::from_std_stream(crate::winsock::socket_here(at.is_ipv6())?);
    socket.connect(at).await
}

#[cfg(not(windows))]
async fn tcp(at: SocketAddr) -> io::Result<TcpStream> {
    TcpStream::connect(at).await
}

fn signs_in(up: &Upstream) -> bool {
    !up.username.is_empty() || !up.password.is_empty()
}

fn sign_in_header(up: &Upstream) -> String {
    if !signs_in(up) {
        return String::new();
    }
    let pair = format!("{}:{}", up.username, up.password);
    format!("Proxy-Authorization: Basic {}\r\n", base64(pair.as_bytes()))
}

fn refused(why: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::ConnectionRefused, why.into())
}

/// Ask an HTTP proxy for a tunnel. Gives whatever it sent past its answer.
async fn http_tunnel(line: &mut Line, up: &Upstream, host: &str, port: u16) -> io::Result<Vec<u8>> {
    let to = address(host, port);
    let ask = format!("CONNECT {to} HTTP/1.1\r\nHost: {to}\r\n{}\r\n", sign_in_header(up));
    line.write_all(ask.as_bytes()).await?;
    let (answer, rest) = read_head(line).await?;
    let answer = String::from_utf8_lossy(&answer);
    let status = answer.lines().next().unwrap_or("").trim();
    let code = status.split_whitespace().nth(1).and_then(|code| code.parse::<u16>().ok());
    match code {
        Some(200..=299) => Ok(rest),
        Some(407) if signs_in(up) => Err(refused("The proxy refused the username or password")),
        Some(407) => Err(refused("The proxy asks for a username and password")),
        Some(_) => Err(refused(format!("The proxy answered: {status}"))),
        None => Err(refused("This is not an HTTP proxy")),
    }
}

async fn socks5(line: &mut Line, up: &Upstream, host: &str, port: u16) -> io::Result<()> {
    let signing_in = signs_in(up);
    // The ways to sign in offered: none, and a username and password if there is one.
    let hello: &[u8] = if signing_in { &[5, 2, 0, 2] } else { &[5, 1, 0] };
    line.write_all(hello).await?;
    let mut chosen = [0u8; 2];
    line.read_exact(&mut chosen).await?;
    match chosen {
        [5, 0] => {}
        [5, 2] if signing_in => {
            let (user, pass) = (up.username.as_bytes(), up.password.as_bytes());
            if user.len() > 255 || pass.len() > 255 {
                return Err(refused("SOCKS5 takes a username and password of at most 255 bytes each"));
            }
            let mut sign_in = vec![1, user.len() as u8];
            sign_in.extend_from_slice(user);
            sign_in.push(pass.len() as u8);
            sign_in.extend_from_slice(pass);
            line.write_all(&sign_in).await?;
            let mut answer = [0u8; 2];
            line.read_exact(&mut answer).await?;
            if answer[1] != 0 {
                return Err(refused("The proxy refused the username or password"));
            }
        }
        [5, _] if signing_in => return Err(refused("The proxy takes neither this username and password nor no sign-in")),
        [5, _] => return Err(refused("The proxy asks for a username and password")),
        _ => return Err(refused("This is not a SOCKS5 proxy")),
    }

    let mut ask = vec![5, 1, 0];
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            ask.push(1);
            ask.extend_from_slice(&ip.octets());
        }
        Ok(IpAddr::V6(ip)) => {
            ask.push(4);
            ask.extend_from_slice(&ip.octets());
        }
        // The proxy looks the name up, as browsers have it do.
        Err(_) => {
            if host.len() > 255 {
                return Err(refused("The site's name is too long for SOCKS5"));
            }
            ask.push(3);
            ask.push(host.len() as u8);
            ask.extend_from_slice(host.as_bytes());
        }
    }
    ask.extend_from_slice(&port.to_be_bytes());
    line.write_all(&ask).await?;

    let mut answer = [0u8; 4];
    line.read_exact(&mut answer).await?;
    if answer[0] != 5 {
        return Err(refused("This is not a SOCKS5 proxy"));
    }
    if answer[1] != 0 {
        return Err(refused(socks5_says(answer[1])));
    }
    // The address the proxy went out from, which nothing here needs.
    let bound = match answer[3] {
        1 => 4,
        4 => 16,
        3 => {
            let mut size = [0u8; 1];
            line.read_exact(&mut size).await?;
            size[0] as usize
        }
        _ => return Err(refused("This is not a SOCKS5 proxy")),
    };
    let mut skipped = vec![0u8; bound + 2];
    line.read_exact(&mut skipped).await?;
    Ok(())
}

fn socks5_says(code: u8) -> &'static str {
    match code {
        2 => "The proxy's rules do not allow this site",
        3 => "The proxy can't reach that network",
        4 => "The proxy can't reach the site",
        5 => "The site refused the proxy",
        6 => "The proxy's line to the site timed out",
        7 | 8 => "The proxy does not take this kind of request",
        _ => "The SOCKS5 proxy failed",
    }
}

async fn socks4(line: &mut Line, up: &Upstream, host: &str, port: u16) -> io::Result<()> {
    // As browsers do: the name is looked up here, and the proxy is given the
    // site's IPv4 address, the only kind SOCKS4 knows.
    let ip = match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip,
        _ => tokio::net::lookup_host((host, port))
            .await?
            .find_map(|at| match at.ip() {
                IpAddr::V4(ip) => Some(ip),
                IpAddr::V6(_) => None,
            })
            .ok_or_else(|| refused("SOCKS4 reaches IPv4 addresses only, and this site has none"))?,
    };
    let mut ask = vec![4, 1];
    ask.extend_from_slice(&port.to_be_bytes());
    ask.extend_from_slice(&ip.octets());
    ask.extend_from_slice(up.username.as_bytes());
    ask.push(0);
    line.write_all(&ask).await?;
    let mut answer = [0u8; 8];
    line.read_exact(&mut answer).await?;
    match answer[1] {
        0x5A => Ok(()),
        0x5C | 0x5D => Err(refused("The SOCKS4 proxy refused this user")),
        _ => Err(refused("The SOCKS4 proxy refused")),
    }
}

fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let at = |i: usize| three.get(i).copied().unwrap_or(0) as u32;
        let all = at(0) << 16 | at(1) << 8 | at(2);
        for i in 0..4 {
            if i <= three.len() {
                out.push(LETTERS[(all >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}
