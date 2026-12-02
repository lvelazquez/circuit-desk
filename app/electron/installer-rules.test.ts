import { describe, expect, it } from "vitest";
import { BUILDS_URL, installerMayRequest, looksLikeInstaller, opensInBrowser } from "./installer-rules.ts";

const page = "file:///Users/someone/install/rc_uploader.html";

describe("firmware installer rules", () => {
  it("accepts a page with the installer's controls", () => {
    const html = `<title>CIRCUIT-HACKS</title>${["btnSend", "btnAbort", "btnId", "ver"].map((id) => `<i id="${id}"></i>`).join("")}`;
    expect(looksLikeInstaller(html)).toBe(true);
    expect(looksLikeInstaller(html.replace('id="btnSend"', ""))).toBe(false);
    expect(looksLikeInstaller("<p>CIRCUIT-HACKS</p>")).toBe(false);
  });

  it("lets the window load itself and the published builds", () => {
    expect(installerMayRequest(`${page}?lang=en`, page)).toBe(true);
    expect(installerMayRequest(`${BUILDS_URL}index.json`, page)).toBe(true);
  });

  it("sends only known https links to the browser", () => {
    expect(opensInBrowser("https://components.novationmusic.com/api/v2/firmwares/168/file")).toBe(true);
    for (const url of ["http://github.com/x", "https://github.com.example.com/x", "file:///etc/passwd", "nonsense"]) expect(opensInBrowser(url), url).toBe(false);
  });

  it("blocks other files and hosts", () => {
    for (const url of ["file:///etc/passwd", "file:///Users/someone/install/other.html", "https://example.com/builds/x.json",
      "https://ghillermo.github.io/CIRCUIT-HACKS-RC/app.html", `${BUILDS_URL}../app.html`, "app://circuit-desk/", "not a url"]) {
      expect(installerMayRequest(url, page), url).toBe(false);
    }
  });
});
