import { readFileSync, writeFileSync } from "node:fs";

const prereleaseIdentifier = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const semver = new RegExp(
	`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-${prereleaseIdentifier}(?:\\.${prereleaseIdentifier})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
);

function isVersion(value) {
	return typeof value === "string" && value === value.trim() && semver.test(value);
}

const targetVersion = process.env.npm_package_version;
if (!targetVersion) {
	console.error(
		"version-bump: target version is missing. Expected npm_package_version to be set " +
			"(run via `bun run version` / `npm version <ver>`).",
	);
	process.exit(1);
}
if (!isVersion(targetVersion)) {
	console.error(`version-bump: npm_package_version must be valid SemVer: ${targetVersion}`);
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
	let document;
	try {
		document = JSON.parse(raw);
	} catch (err) {
		console.error(
			`version-bump: ${file} is not valid JSON: ${err.message}`,
		);
		process.exit(1);
	}
	if (!document || typeof document !== "object" || Array.isArray(document)) {
		console.error(`version-bump: ${file} must contain a JSON object.`);
		process.exit(1);
	}
	return document;
}

const manifest = readJSON("manifest.json");
const versions = readJSON("versions.json");
const { minAppVersion } = manifest;
if (!isVersion(minAppVersion)) {
	console.error("version-bump: manifest.json minAppVersion must be valid SemVer.");
	process.exit(1);
}
if (Object.hasOwn(versions, targetVersion)) {
	if (versions[targetVersion] !== minAppVersion) {
		console.error(`version-bump: versions.json already assigns a different minimum app version to ${targetVersion}.`);
		process.exit(1);
	}
} else {
	const nextVersions = { ...versions, [targetVersion]: minAppVersion };
	writeFileSync("versions.json", JSON.stringify(nextVersions, null, "\t") + "\n");
}
writeFileSync("manifest.json", JSON.stringify({ ...manifest, version: targetVersion }, null, "\t") + "\n");
