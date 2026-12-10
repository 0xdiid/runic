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

// What most readers need, in reading order. Everything else is reference, filed by the first rule that matches.
const GUIDE_GROUPS = [
    ["Start here", ["GETTING-STARTED", "HELLO-WORLD", "BEYOND-HELLO"]],
    ["Build your game", ["GAME-JSON", "ADVENTURE-HUD", "CACHE-AUTHORING", "VFX-AUTHORING", "CHARACTER-CREATION", "SIGN-IN", "GUEST-PLAY"]],
    ["Ship it", ["TESTING", "DEPLOYING", "CONTRACTS"]],
    ["How it works", ["ARCHITECTURE", "DETERMINISM", "RUNIC", "PORTING"]],
];
const GUIDES = GUIDE_GROUPS.flatMap(([, names]) => names);
const REFERENCE = [
    ["Combat", "Attacks, targeting, status effects and progression.", /^(COMBAT|PLAYER-NPC-ATTACK|NPC-ATTACK|NPC-EVASION|NPC-TARGET|STATUS-CHANGE)/],
    ["Death and instances", "Death recovery and private instances.", /DEATH|^INSTANCE/],
    ["NPCs", "Spawning, movement, lifetimes and drops.", /^NPC-|ACTOR|PLAYER-NPC-BODIES/],
    ["Items, inventory and payments", "Inventory commits, ground items, banks and payments.", /^(INVENTORY|GROUND|ITEM|BANK|PAYMENT|ATOMIC|IMMEDIATE)/],
    ["Skills, production and quests", "XP, resource nodes, production and quest state.", /^(SKILL|XP|RESOURCE|PRODUCTION|JSON-PRODUCTION|QUEST)/],
    ["World and scripts", "World transactions, script lifecycle, travel and locations.", /^(WORLD|SCRIPT|LOCATION|PLAYER-|INTERFACE|ACCOUNT)/],
    ["Client and cache", "The interface, audio and cache lookups.", /./],
];
const isReview = (name) => /AUDIT|REVIEW|BACKLOG|GAPS|PROGRESS|REPLAY/.test(name);

const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Links between docs become links between pages; links out of docs/ go to the repository. */
function relink(html, dir) {
    return html.replace(/href="([^"]+)"/g, (whole, href) => {
        if (/^([a-z]+:|#)/i.test(href)) return whole;
        const [path, hash = ""] = href.split(/(?=#)/);
        if (path === "../deploy/README.md") return `href="DEPLOYING.html${hash}"`;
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
<nav><a href="${base}GETTING-STARTED.html">Start</a><a href="${base}docs.html">Docs</a><a href="${repo}">GitHub</a></nav>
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

// The deploy guide lives beside the scripts it documents.
entries.push({ name: "DEPLOYING", href: "DEPLOYING.html", title: "Deploying", group: "guides", source: await readFile(`${root}deploy/README.md`, "utf8"), dir: "" });

const by = (group) => entries.filter((e) => e.group === group);
const guides = GUIDES.map((name) => entries.find((e) => e.name === name)).filter(Boolean);
const guideGroups = GUIDE_GROUPS.map(([title, names]) => ({ title, items: guides.filter((g) => names.includes(g.name)) }));
const reference = REFERENCE.map(([title, note]) => ({ title, note, items: [] }));
for (const entry of by("reference")) reference[REFERENCE.findIndex(([, , match]) => match.test(entry.name))].items.push(entry);
const aside = (base) => `<aside>${guideGroups.map((g) => `<p>${g.title}</p>${list(g.items.map((d) => ({ ...d, href: base + d.href })))}`).join("")}<p><a href="${base}docs.html">All documents</a></p></aside>\n`;
const folded = (g) => `<details><summary>${g.title} <span>${g.items.length}</span></summary>${g.note ? `<p>${g.note}</p>` : ""}${list(g.items)}</details>`;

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
${guideGroups.map((g) => `<h2>${g.title}</h2>${list(g.items)}`).join("\n")}
<h2>Engine reference</h2><p>One document per engine mechanism: what it does, the rules it keeps and how content uses it. Open a topic when you need it.</p>
${reference.map(folded).join("\n")}
<h2>Project internals</h2><p>Audits, reviews and tracked work. Useful to contributors, not needed to build a game.</p>
${folded({ title: "Reviews and tracked work", items: by("reviews") })}</article>`,
}));

// The README holds the two prompts; the landing page offers them to copy.
const prompts = [...(await readFile(`${root}README.md`, "utf8")).matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1].trim());
const promptBox = (title, note, text) => `<div class="prompt"><h3>${title}</h3><p>${note}</p><pre><code>${escape(text)}</code></pre><button type="button" class="button copy">Copy prompt</button></div>`;
const hello = await readFile(`${docs}HELLO-WORLD.md`, "utf8");
const sample = /```ts\n([\s\S]*?)```/.exec(hello)?.[1] ?? "";
// A game an agent built from the first prompt: every shot in docs/site/shots, in this order.
const SHOTS = [
    ["village", "The starting village"],
    ["region", "One of eight regions"],
    ["combat", "Combat"],
    ["shop", "Shops and an economy"],
    ["home", "A home the player owns and furnishes"],
    ["gear", "Gear and skills"],
].filter(([name]) => existsSync(`${docs}site/shots/${name}.jpg`));
const gallery = SHOTS.length ? `<section class="gallery">
<h2>What one prompt built</h2>
<p>An agent was given the first prompt above and nothing else. About 70 minutes later it had this game: eight regions, 19 pieces of gear, ten skills, five shops, a bank, homes, three bosses and three quests. Nothing was fixed by hand. The player models and music are the sample game's.</p>
<div>${SHOTS.map(([name, caption]) => `<figure><a href="shots/${name}.jpg"><img src="shots/${name}.jpg" alt="${caption}" width="1280" height="800" loading="lazy"></a><figcaption>${caption}</figcaption></figure>`).join("")}</div>
</section>` : "";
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
${gallery}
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

A game is a directory under games/ with a game.json, a content pack and its own cache. Start with Getting started and Hello World, then Beyond Hello for combat, gear and the interface.

${guideGroups.map((g) => `## ${g.title}\n\n${g.items.map(line).join("\n")}`).join("\n\n")}

${reference.map((g) => `## Reference: ${g.title}\n\n${g.items.map(line).join("\n")}`).join("\n\n")}

## Optional

${by("reviews").filter((e) => e.source).map(line).join("\n")}
`);

await cp(`${root}tools/docs-site.css`, `${out}site.css`);
if (preview) await cp(`${docs}site/preview.jpg`, `${out}preview.jpg`);
if (gallery) await cp(`${docs}site/shots`, `${out}shots`, { recursive: true });
console.log(`docs site: ${entries.length} documents in build/site`);
