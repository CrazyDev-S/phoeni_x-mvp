/**
 * Where one record opens. The id is in the query, not the path: the desktop app
 * ships these pages as plain files, and a file cannot exist for every id.
 * next.config.ts sends the older `/resumes/<id>` style addresses here.
 */
const at = (page: string) => (id: string) => `${page}?id=${encodeURIComponent(id)}`;

export const proposalPath = at("/freelancing/proposals/view");
export const applicationPath = at("/remote/applications/view");
export const resumePath = at("/remote/resumes/view");
export const tailoredPath = at("/remote/resumes/tailored");
