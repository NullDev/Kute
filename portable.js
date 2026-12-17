import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const releaseDir = path.join(process.cwd(), "target", "release");
const stageDir = path.join(process.cwd(), "target", "portable");
const appDir = path.join(stageDir, "kute");
const zipPath = path.join(process.cwd(), "target", "kute-x86_64-portable.zip");

try {
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });

    fs.cpSync(path.join(releaseDir, "dist"), appDir, { recursive: true });
    for (const file of ["kute.exe", "kute.pdb"]) fs.copyFileSync(path.join(releaseDir, file), path.join(appDir, file));
    fs.writeFileSync(path.join(appDir, "portable.flag"), "");

    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    const result = spawnSync(tar, ["-a", "-c", "-f", zipPath, "-C", stageDir, "kute"], { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`tar exited with ${result.status ?? result.error}`);

    console.log(`Wrote ${zipPath}`);
}
catch (error){
    console.error("cannot build the portable zip", error);
    process.exitCode = 1;
}
