// Builds the documentation site from docs/ into build/site: node tools/docs-site.mjs
// A landing page, one page per Markdown file, and the review pages as they are.
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { marked } from "marked";

const root = fileURLToPath(new URL("../", import.meta.url));
const docs = `${root}docs/`;
const out = `${root}build/site/`;
const repo = "https://github.com/0xdiid/runic";

const GUIDES = ["HELLO-WORLD", "ARCHITECTURE", "RUNIC", "CACHE-AUTHORING", "VFX-AUTHORING", "CHARACTER-CREATION", "SIGN-IN", "GUEST-PLAY", "CONTRACTS", "DETERMINISM", "PORTING"];
const isReview = (name) => /AUDIT|REVIEW|BACKLOG|GAPS|PROGRESS/.test(name);

const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Links between docs become links between pages; links out of docs/ go to the repository. */
function relink(html, dir) {
    return html.replace(/href="([^"]+)"/g, (whole, href) => {
        if (/^([a-z]+:|#)/i.test(href)) return whole;
        const [path, hash = ""] = href.split(/(?=#)/);
        if (path.startsWith("../")) {
            const kind = /\.[a-z0-9]+$/i.test(path) ? "blob" : "tree";
            return `href="${repo}/${kind}/main/${path.replace(/^(\.\.\/)+/, "")}${hash}"`;
        }
        return `href="${path.replace(/\.md$/, ".html")}${hash}"`;
    }).replace(/<h([23])>(.*?)<\/h\1>/g, (_, level, text) => `<h${level} id="${slug(text)}">${text}</h${level}>`);
}

function page({ title, body, base, nav = "", wide = false }) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="Runic is a framework for multiplayer RPGs: React-style game content, a Rust simulation server and a browser client.">
<link rel="stylesheet" href="${base}site.css">
</head>
<body${wide ? ' class="home"' : ""}>
<header class="top">
<a class="brand" href="${base}index.html">Runic</a>
<nav><a href="${base}HELLO-WORLD.html">Start</a><a href="${base}docs.html">Docs</a><a href="${repo}">GitHub</a></nav>
</header>
${nav}<main>
${body}
</main>
<footer>BSD 2-Clause. <a href="${repo}/blob/main/THIRD_PARTY.md">Third-party notices</a>. RuneScape and Old School RuneScape are Jagex trademarks; this project is unaffiliated.</footer>
</body>
</html>
`;
}

const list = (items) => `<ul class="index">${items.map((d) => `<li><a href="${d.href}">${escape(d.title)}</a></li>`).join("")}</ul>`;

await rm(out, { recursive: true, force: true });
await mkdir(`${out}reviews`, { recursive: true });

const entries = [];
for (const dir of ["", "reviews/"]) {
    for (const file of (await readdir(docs + dir)).sort()) {
        const name = file.replace(/\.(md|html)$/, "");
        if (file.endsWith(".html") && dir) {
            const html = await readFile(docs + dir + file, "utf8");
            await cp(docs + dir + file, out + dir + file);
            entries.push({ name, href: dir + file, title: /<title>(.*?)<\/title>/s.exec(html)?.[1].trim() ?? name, group: "reviews" });
        } else if (file.endsWith(".md") && !(dir && name === "README")) {
            const source = await readFile(docs + dir + file, "utf8");
            const title = /^# (.+)$/m.exec(source)?.[1].replace(/`/g, "") ?? name;
            const group = dir || isReview(name) ? "reviews" : GUIDES.includes(name) ? "guides" : "reference";
            entries.push({ name, href: `${dir}${name}.html`, title, group, source, dir });
        }
    }
}

const aside = (base) => `<aside><p>Guides</p>${list(guides.map((g) => ({ ...g, href: base + g.href })))}<p><a href="${base}docs.html">All documents</a></p></aside>\n`;
const by = (group) => entries.filter((e) => e.group === group);
const guides = GUIDES.map((name) => entries.find((e) => e.name === name)).filter(Boolean);

for (const entry of entries.filter((e) => e.source)) {
    const base = entry.dir ? "../" : "";
    const body = `<article>${relink(marked.parse(entry.source), entry.dir)}</article>`;
    await writeFile(out + entry.href, page({ title: `${entry.title} · Runic`, body, base, nav: aside(base) }));
}

await writeFile(`${out}docs.html`, page({
    title: "Documentation · Runic",
    base: "",
    nav: aside(""),
    body: `<article><h1>Documentation</h1>
<h2>Guides</h2>${list(guides)}
<h2>Reference</h2><p>One document per engine mechanism: what it does, the rules it keeps and how content uses it.</p>${list(by("reference"))}
<h2>Reviews and tracked work</h2>${list(by("reviews"))}</article>`,
}));

// The README holds the two prompts; the landing page offers them to copy.
const prompts = [...(await readFile(`${root}README.md`, "utf8")).matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1].trim());
const promptBox = (title, note, text) => `<div class="prompt"><h3>${title}</h3><p>${note}</p><pre><code>${escape(text)}</code></pre><button type="button" class="button copy">Copy prompt</button></div>`;
const hello = await readFile(`${docs}HELLO-WORLD.md`, "utf8");
const sample = /```ts\n([\s\S]*?)```/.exec(hello)?.[1] ?? "";
const preview = existsSync(`${docs}site/preview.jpg`) ? `<figure><img src="preview.jpg" alt="The Hello sample game running in the browser client" width="800" height="500"><figcaption>The Hello sample game, running on the stock client.</figcaption></figure>` : "";
await writeFile(`${out}index.html`, page({
    title: "Runic: a framework for multiplayer RPGs",
    base: "",
    wide: true,
    body: `<section class="hero">
<p class="eyebrow">Open source, in progress</p>
<h1>Write a multiplayer RPG the way you write a React app.</h1>
<p class="lede">Runic is a framework for tick-based online RPGs. Game content is declarative TypeScript, the world runs on a deterministic Rust server, and players join from a WebGL client in the browser.</p>
<p class="actions"><a class="button" href="HELLO-WORLD.html">Build Hello World</a><a class="button quiet" href="${repo}">View on GitHub</a></p>
</section>
<section class="agent">
<h2>Give this to your agent</h2>
<p>Most games on Runic are built with a coding agent. Paste one of these into yours.</p>
${promptBox("Build a game in one prompt", "A full first game: regions, gear, skills, shops, homes, bosses and quests.", prompts[0])}
${promptBox("Ask what Runic can do", "A research brief. Your agent reads the docs and reports back.", prompts[1])}
<p class="hint">Agents can read every document as plain text from <a href="llms.txt">llms.txt</a>.</p>
</section>
${preview}
<section class="split">
<div>
<h2>Content is a component tree</h2>
<p>A game is a directory: a <code>game.json</code>, a pack of content and its own cache of models, maps and interfaces. The pack mounts NPCs, shops, quests and interfaces as components, and the server runs it in a sandbox.</p>
<p><a href="RUNIC.html">Read the design</a></p>
</div>
<pre><code>${escape(sample.trim())}</code></pre>
</section>
<section class="pillars">
<div><h3>A server that replays</h3><p>The simulation is deterministic and journaled. A world can be replayed tick for tick, checked against its journal and anchored on chain.</p><a href="DETERMINISM.html">Determinism</a></div>
<div><h3>A studio for the world</h3><p>Rooms, objects and models are authored in the browser, checked, and published into the running game.</p><a href="CACHE-AUTHORING.html">Cache authoring</a></div>
<div><h3>Sign-in your way</h3><p>Name and password by default. A game can turn on wallet sign-in, guest play and on-chain characters.</p><a href="SIGN-IN.html">Sign-in</a></div>
<div><h3>One repo, many games</h3><p>The engine names no game. Each game lives in its own directory and pins the engine commit it runs on.</p><a href="ARCHITECTURE.html">Architecture</a></div>
</section>
<section class="start">
<h2>Run the sample game</h2>
<pre><code>git clone ${repo}.git
cd runic
corepack yarn install
corepack yarn dev</code></pre>
<p>Needs Node.js 22.18 or later, Corepack and a Rust toolchain. Then <a href="HELLO-WORLD.html">start a game of your own</a> or browse <a href="docs.html">all ${entries.length} documents</a>.</p>
</section>
<script>
for (const button of document.querySelectorAll(".copy")) {
    button.addEventListener("click", async () => {
        const text = button.previousElementSibling;
        try {
            await navigator.clipboard.writeText(text.textContent);
            button.textContent = "Copied";
        } catch {
            // No clipboard access: select the prompt so one key press copies it.
            getSelection().selectAllChildren(text);
            button.textContent = "Selected, now copy";
        }
        setTimeout(() => (button.textContent = "Copy prompt"), 2000);
    });
}
</script>`,
}));

// Plain-text copies and an index of them, for agents (llmstxt.org).
const site = "https://0xdiid.github.io/runic/";
const line = (e) => `- [${e.title}](${site}${e.dir}${e.name}.md)`;
for (const entry of entries.filter((e) => e.source)) await writeFile(`${out}${entry.dir}${entry.name}.md`, entry.source);
await writeFile(`${out}llms.txt`, `# Runic

> A framework for tick-based multiplayer RPGs: declarative TypeScript game content, a deterministic Rust simulation server and a WebGL browser client. Source: ${repo}

A game is a directory under games/ with a game.json, a content pack and its own cache. Start with Hello World, then the design and cache authoring guides.

## Guides

${guides.map(line).join("\n")}

## Reference

${by("reference").map(line).join("\n")}

## Optional

${by("reviews").filter((e) => e.source).map(line).join("\n")}
`);

await cp(`${root}tools/docs-site.css`, `${out}site.css`);
if (preview) await cp(`${docs}site/preview.jpg`, `${out}preview.jpg`);
await writeFile(`${out}.nojekyll`, "");
console.log(`docs site: ${entries.length} documents in build/site`);
