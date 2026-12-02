// What the firmware installer window may load and do. Pure, so it is tested without Electron.

/** Where the installer's "check for new versions" link reads the published builds from. */
export const BUILDS_URL = "https://ghillermo.github.io/CIRCUIT-HACKS-RC/builds/";

/** The page's links to these hosts open in the user's browser; other links do nothing. */
const LINK_HOSTS: ReadonlySet<string> = new Set(["components.novationmusic.com", "ghillermo.github.io", "github.com"]);
export const opensInBrowser = (url: string): boolean => {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && LINK_HOSTS.has(u.hostname);
};

/** The chosen file looks like CIRCUIT-HACKS' rc_uploader.html: its Send, Cancel and version controls are there. */
export function looksLikeInstaller(html: string): boolean {
  return /CIRCUIT-HACKS/i.test(html) && ["btnSend", "btnAbort", "btnId", "ver"].every((id) => html.includes(`id="${id}"`));
}

/** The URL without its query and fragment. */
const bare = (url: string): string => url.split(/[?#]/)[0] ?? "";

export const isInstallerPage = (url: string, page: string): boolean => bare(url) === bare(page);

/** Everything else the window asks for is blocked. */
export function installerMayRequest(url: string, page: string): boolean {
  if (/^(devtools|data|blob):/.test(url) || isInstallerPage(url, page)) return true;
  // Normalised first, so "builds/../" cannot step outside the folder.
  return URL.canParse(url) && new URL(url).href.startsWith(BUILDS_URL);
}
