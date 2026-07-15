import { readFileSync, writeFileSync } from "fs";

const targetVersion = process.env.npm_package_version;

if (!targetVersion) {
	console.error(
		"version-bump: target version is missing. Expected npm_package_version to be set " +
			"(run via `bun run version` / `npm version <ver>`).",
	);
	process.exit(1);
}

function readJSON(file) {
	let raw;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		console.error(`version-bump: cannot read ${file}: ${err.message}`);
		process.exit(1);
	}
	try {
		return JSON.parse(raw);
	} catch (err) {
		console.error(
			`version-bump: ${file} is not valid JSON: ${err.message}`,
		);
		process.exit(1);
	}
}

// read minAppVersion from manifest.json and bump version to target version
const manifest = readJSON("manifest.json");
const { minAppVersion } = manifest;
manifest.version = targetVersion;
writeFileSync("manifest.json", JSON.stringify(manifest, null, "\t"));

// update versions.json: add an entry for the target version whenever its key is
// absent — even if another version already maps to the same minAppVersion. The
// version → minAppVersion map is allowed to repeat minAppVersion across releases.
const versions = readJSON("versions.json");
if (!(targetVersion in versions)) {
	versions[targetVersion] = minAppVersion;
	writeFileSync("versions.json", JSON.stringify(versions, null, "\t"));
}
