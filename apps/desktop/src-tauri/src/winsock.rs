//! The app's own lines on Windows' own TCP, below any layered service provider
//! (LSP): the extension's, and the proxy relay's (`proxy.rs`). Some VPNs layer
//! themselves over TCP that way and so run inside every program that opens a
//! socket: Astrill's ASProxy64.dll crashed PhoeniX on the first connection it
//! accepted. The extension's line never leaves this computer, and the relay's
//! go where the user's own proxy says, so neither has anything to gain from them.

use std::{
    io, mem,
    net::{TcpListener, TcpStream},
    os::windows::io::FromRawSocket,
    ptr,
    sync::OnceLock,
};

use windows_sys::Win32::Networking::WinSock::{
    bind, closesocket, listen, WSAEnumProtocolsW, WSAGetLastError, WSASocketW, WSAStartup,
    ADDRESS_FAMILY, AF_INET, AF_INET6, BASE_PROTOCOL, INVALID_SOCKET, IPPROTO_TCP, SOCKADDR,
    SOCKADDR_IN, SOCKET, SOCK_STREAM, WSADATA, WSAPROTOCOL_INFOW, WSA_FLAG_NO_HANDLE_INHERIT,
    WSA_FLAG_OVERLAPPED, XP1_IFS_HANDLES,
};

/// Listen on 127.0.0.1 at `port`, or any free port at 0. Sockets it accepts
/// are on the same TCP.
pub fn listen_here(port: u16) -> io::Result<TcpListener> {
    unsafe {
        let socket = own_socket(AF_INET)?;

        let mut address: SOCKADDR_IN = mem::zeroed();
        address.sin_family = AF_INET;
        address.sin_port = port.to_be();
        address.sin_addr.S_un.S_addr = u32::from_ne_bytes([127, 0, 0, 1]);
        let size = mem::size_of::<SOCKADDR_IN>() as i32;
        if bind(socket, &address as *const SOCKADDR_IN as *const SOCKADDR, size) != 0
            || listen(socket, 128) != 0
        {
            let error = last_error();
            closesocket(socket);
            return Err(error);
        }

        let listener = TcpListener::from_raw_socket(socket as u64);
        listener.set_nonblocking(true)?;
        Ok(listener)
    }
}

/// A socket for an IPv6 address or an IPv4 one, not yet connected, set not to
/// block, as tokio's `TcpSocket::from_std_stream` takes it.
pub fn socket_here(v6: bool) -> io::Result<TcpStream> {
    let socket = unsafe { own_socket(if v6 { AF_INET6 } else { AF_INET })? };
    let stream = unsafe { TcpStream::from_raw_socket(socket as u64) };
    stream.set_nonblocking(true)?;
    Ok(stream)
}

unsafe fn own_socket(family: ADDRESS_FAMILY) -> io::Result<SOCKET> {
    start()?;
    let tcp = own_tcp(family)?;
    let flags = WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT;
    let socket = WSASocketW(family as i32, SOCK_STREAM, IPPROTO_TCP, &tcp, 0, flags);
    if socket == INVALID_SOCKET {
        return Err(last_error());
    }
    Ok(socket)
}

/// Winsock, started once for these sockets. Windows counts start-ups, so std's
/// own is unaffected.
fn start() -> io::Result<()> {
    static STARTED: OnceLock<i32> = OnceLock::new();
    let code = *STARTED.get_or_init(|| unsafe {
        let mut data: WSADATA = mem::zeroed();
        WSAStartup(0x0202, &mut data)
    });
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code))
    }
}

/// Windows' TCP entry in the catalog for `family`, not one an LSP has put above it.
unsafe fn own_tcp(family: ADDRESS_FAMILY) -> io::Result<WSAPROTOCOL_INFOW> {
    let entry = mem::size_of::<WSAPROTOCOL_INFOW>();
    // Asked with no room first, to learn how much the catalog needs.
    let mut size = 0u32;
    WSAEnumProtocolsW(ptr::null(), ptr::null_mut(), &mut size);
    let room = size as usize / entry + 1;
    let mut entries: Vec<WSAPROTOCOL_INFOW> = Vec::with_capacity(room);
    let mut size = (room * entry) as u32;
    let found = WSAEnumProtocolsW(ptr::null(), entries.as_mut_ptr(), &mut size);
    if found < 0 {
        return Err(last_error());
    }
    entries.set_len(found as usize);
    entries
        .into_iter()
        .find(|tcp| {
            tcp.iAddressFamily == family as i32
                && tcp.iSocketType == SOCK_STREAM
                && tcp.iProtocol == IPPROTO_TCP
                && tcp.ProtocolChain.ChainLen == BASE_PROTOCOL as i32
                && (tcp.dwServiceFlags1 & XP1_IFS_HANDLES) != 0
        })
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Windows' own TCP is missing"))
}

unsafe fn last_error() -> io::Error {
    io::Error::from_raw_os_error(WSAGetLastError())
}
