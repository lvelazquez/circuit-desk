// Manual check of the Live push against a real Live (not run by tests): lists Producer Pal's tools,
// then, with --push, pushes a project's Session clips into the open Live set and prints the status.
// Usage: node tools/live-push.ts [--push] [project.ncs]   (CIRCUIT_DESK_LIVE_URL overrides the URL)
// Without --push nothing in the set is changed (ppal-connect and the tool list only).
import { ProjectService } from "@circuit-desk/core-service";
import { DEFAULT_LIVE_URL, LiveError, ProducerPal } from "@circuit-desk/live";

const args = process.argv.slice(2);
const push = args.includes("--push");
const file = args.find((a) => !a.startsWith("--"));
const url = process.env["CIRCUIT_DESK_LIVE_URL"] ?? DEFAULT_LIVE_URL;

try {
  const pp = await ProducerPal.connect({ url });
  console.log(`Producer Pal at ${url}: ${pp.tools.length} tools\n  ${pp.tools.join("\n  ")}`);
  await pp.close();
} catch (e) {
  console.error(e instanceof LiveError ? `${e.state}: ${e.message}` : e);
  process.exit(1);
}

if (push) {
  if (!file) { console.error("--push needs a project file"); process.exit(1); }
  const service = new ProjectService(undefined, { live: { url } });
  const { id } = service.openProject(file);
  console.log(JSON.stringify(await service.pushToLive(id), null, 2));
  await service.setLiveLink(id, false);
}
