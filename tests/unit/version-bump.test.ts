import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const script = resolve("version-bump.mjs");
const manifest = '{"version":"1.0.4","minAppVersion":"1.13.0"}';
const versions = '{"1.0.4":"1.13.0"}';

function update(beforeManifest: string, beforeVersions: string, target: string) {
	const cwd = mkdtempSync(join(tmpdir(), "csv-editor-version-"));
	const manifestPath = join(cwd, "manifest.json");
	const versionsPath = join(cwd, "versions.json");
	try {
		writeFileSync(manifestPath, beforeManifest);
		writeFileSync(versionsPath, beforeVersions);
		const result = spawnSync(process.execPath, [script], {
			cwd,
			env: { ...process.env, npm_package_version: target },
			encoding: "utf8",
		});
		return {
			status: result.status,
			manifest: readFileSync(manifestPath, "utf8"),
			versions: readFileSync(versionsPath, "utf8"),
		};
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
}

test.each([
	[manifest, "{", "1.0.5"],
	["[]", versions, "1.0.5"],
	[manifest, versions, "v1.0.5"],
	['{"version":"1.0.4","minAppVersion":"invalid"}', versions, "1.0.5"],
])("invalid inputs preserve both release files", (beforeManifest, beforeVersions, target) => {
	expect(update(beforeManifest, beforeVersions, target)).toEqual({
		status: 1,
		manifest: beforeManifest,
		versions: beforeVersions,
	});
});

test("adds a separate mapping for releases sharing the minimum app version", () => {
	const result = update(manifest, versions, "1.0.5");
	expect(result.status).toBe(0);
	expect(JSON.parse(result.manifest)).toEqual({ version: "1.0.5", minAppVersion: "1.13.0" });
	expect(JSON.parse(result.versions)).toEqual({ "1.0.4": "1.13.0", "1.0.5": "1.13.0" });
});
