import path from "node:path";
import { appendFile, readFile } from "node:fs/promises";
import { build, transform } from "esbuild";

/**
 * @type {import("esbuild").Plugin}
 */
export const minifyCSS = {
    name: "minifyCSS",
    setup(pluginBuild){
        pluginBuild.onLoad({ filter: /\.css$/ }, async(args) => {
            const file = await readFile(args.path, "utf8");
            const css = await transform(file, { loader: "css", minify: true });
            return { loader: "text", contents: css.code };
        });
    },
};

/**
 * @type {import("esbuild").Plugin}
 */
export const textMinifyPlugin = {
    name: "textMinifyPlugin",
    setup(pluginBuild){
        pluginBuild.onLoad({ filter: /\.html$/ }, async(args) => {
            const contents = await readFile(args.path, "utf8");
            return { loader: "text", contents: contents.replace(/\s+/g, " ").trim() };
        });
    },
};

/**
 * `import code from "popup-script:./queue.ts"` gives the minified source as a string, for code injected elsewhere.
 *
 * @type {import("esbuild").Plugin}
 */
export const popupScriptPlugin = {
    name: "popupScriptPlugin",
    setup(pluginBuild){
        pluginBuild.onResolve({ filter: /^popup-script:/ }, (args) => ({
            path: path.resolve(args.resolveDir, args.path.slice("popup-script:".length)),
            namespace: "popup-script",
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "popup-script" }, async(args) => {
            const source = await readFile(args.path, "utf8");
            const result = await transform(source, { loader: "ts", minify: true });
            return { loader: "text", contents: result.code, watchFiles: [args.path] };
        });
    },
};

/**
 * `import settings from "site-settings"` gives the settings that also apply to other games, as an array.
 *
 * @type {import("esbuild").Plugin}
 */
export const siteSettingsPlugin = {
    name: "siteSettingsPlugin",
    setup(pluginBuild){
        pluginBuild.onResolve({ filter: /^site-settings$/ }, () => ({
            path: path.resolve("./src/cSettings.json"),
            namespace: "site-settings",
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "site-settings" }, async(args) => {
            const settings = JSON.parse(await readFile(args.path, "utf8"));
            const shared = Object.values(settings).filter((setting) => setting.sites === true);
            return { loader: "json", contents: JSON.stringify(shared), watchFiles: [args.path] };
        });
    },
};

const SITE_MARKER = "//#kute-site:";

/**
 * @type {import("esbuild").BuildOptions}
 */
const options = {
    bundle: true,
    minify: true,
    format: "iife",
    treeShaking: true,
    minifyWhitespace: true,
    minifySyntax: true,
    ignoreAnnotations: true,
    loader: {
        ".html": "text",
        ".webp": "dataurl",
        ".ogg": "base64",
    },
    plugins: [textMinifyPlugin, minifyCSS, popupScriptPlugin, siteSettingsPlugin],
};

console.log("Starting esbuild process...");
try {
    const site = await build({ ...options, entryPoints: ["./src/frontend/site/main.ts"], write: false });
    await build({ ...options, entryPoints: ["./src/frontend/main.ts"], outfile: "./target/bundle.js" });
    await appendFile("./target/bundle.js", `${SITE_MARKER}${Buffer.from(site.outputFiles[0].contents).toString("base64")}\n`);
    console.log("Build completed successfully!");
}
catch (error){
    console.error("Build failed:", error);
    process.exit(1);
}
