import { rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import type { AstroIntegration } from "astro";
import { defineConfig } from "astro/config";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeSlug from "rehype-slug";

import { siteConfig } from "./src/config/site";
import { darkTheme, lightTheme } from "./src/config/theme";
import { writingConfig } from "./src/config/writing";
import { remarkHoverNotes } from "./src/lib/citations/remarkHoverNotes";
import { defaultMathMacros } from "./src/lib/math/macros";
import { rehypeKatexWithMacros } from "./src/lib/math/rehypeKatexWithMacros";
import { redirectStubHtml } from "./src/lib/routes/shortLinks";
import { collectShortLinks } from "./src/lib/routes/shortLinksSource";
import { remarkWikilinks } from "./src/lib/wikilinks/remarkWikilinks";
import { markdownSyntaxPlugins } from "./src/lib/wikilinks/wikilinks";
import { siteFonts } from "./src/site/fonts";
import { globalMathMacros, mathMacroPacks } from "./src/site/math";

// Dependencies do not always live under the Astro project root. The common
// case is a git worktree: the worktree is the project root, but its
// node_modules holds only caches and packages resolve to the main checkout.
// Vite's dev server only serves files inside `server.fs.allow` (the project
// root by default) and answers 403 otherwise, which silently breaks every
// client island — @astrojs/react's client runtime never loads — and the
// KaTeX web fonts. Resolving a known dependency tells us where node_modules
// actually is; in a normal checkout this is already inside the root and the
// extra entry is a no-op. Dev server only: builds bundle these assets.
const packageRoot = path.dirname(
  path.dirname(createRequire(import.meta.url).resolve("astro/package.json"))
);

// `shortUrl` frontmatter, collected here because Astro needs `redirects` before
// the build starts. A conflicting short link is dropped with a warning rather
// than thrown, so a typo does not take the dev server down mid-edit;
// `npm run validate` reports the same issue as a hard error.
const shortLinks = collectShortLinks();
for (const issue of shortLinks.issues) {
  console.warn(`[shortUrl] ${issue.message}`);
}
const shortLinkPaths = new Set(Object.keys(shortLinks.redirects));

// The syntax plugins come from the same list the writing graph parses with, so
// what renders as a wikilink and what draws an edge on the map cannot drift.
const remarkPlugins: any[] = [
  ...markdownSyntaxPlugins,
  [remarkWikilinks, { contentDir: "src/content/writing", writingRoute: writingConfig.route }],
  remarkHoverNotes
];

const rehypePlugins: any[] = [
  rehypeSlug,
  [
    rehypeAutolinkHeadings,
    {
      behavior: "wrap",
      properties: { className: ["heading-anchor"] }
    }
  ],
  [
    rehypeKatexWithMacros,
    {
      defaultMacros: defaultMathMacros,
      globalMacros: globalMathMacros,
      macroPacks: mathMacroPacks,
      throwOnError: false
    }
  ]
];

// `public/dev/` holds the files the dev pages load by URL (see
// src/pages/dev/[...page].astro): a fixture that checks how a public-path image
// or an embed behaves needs a real file under `public/`. Astro copies all of
// `public/` into `dist/`, so the folder is removed once the build is done, just
// as the dev pages themselves are never built.
const dropDevAssets: AstroIntegration = {
  name: "drop-dev-assets",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      await rm(new URL("dev/", dir), { recursive: true, force: true });
    }
  }
};

// Astro writes a stub page at each short URL, but its template cannot be
// changed and it shows "Redirecting from ..." text before the meta refresh
// fires. Once the build is done, each stub is overwritten with one that
// redirects from `<head>`, before anything is painted (see `redirectStubHtml`).
// Astro's `redirects` config stays the source of truth, so the dev server
// still answers short URLs with a real 301.
const rewriteRedirectStubs: AstroIntegration = {
  name: "rewrite-redirect-stubs",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      for (const [from, to] of Object.entries(shortLinks.redirects)) {
        const file = new URL(`${from.replace(/^\/+|\/+$/g, "")}/index.html`, dir);
        await writeFile(file, redirectStubHtml(to, new URL(to, siteConfig.url).href));
      }
    }
  }
};

export default defineConfig({
  site: siteConfig.url,
  output: "static",
  // Astro 7 defaults to "jsx", which drops the line breaks between inline
  // elements and so joins words ("v1: May" becomes "v1:May"). `true` compresses
  // without changing how the page reads.
  compressHTML: true,
  redirects: shortLinks.redirects,
  fonts: siteFonts,
  devToolbar: {
    enabled: false
  },
  integrations: [
    mdx({
      remarkPlugins,
      rehypePlugins
    }),
    react(),
    // Redirect stubs point at a canonical URL that is itself indexed, so
    // keeping them out of the sitemap avoids advertising duplicate content.
    sitemap({
      filter: (page) => !shortLinkPaths.has(new URL(page).pathname.replace(/\/$/, "") || "/")
    }),
    dropDevAssets,
    rewriteRedirectStubs
  ],
  markdown: {
    remarkPlugins,
    rehypePlugins,
    shikiConfig: {
      // One theme per site theme, picked by the two ids in `theme.light` /
      // `theme.dark`. `defaultColor: false` makes Shiki emit `--shiki-light`
      // and `--shiki-dark` custom properties on each token instead of a
      // literal `style="color:#..."`, which is what lets a code block follow
      // `data-theme` at all — see the mapping in src/styles/article.css.
      themes: {
        light: lightTheme.shiki,
        dark: darkTheme.shiki
      },
      defaultColor: false
    }
  },
  vite: {
    plugins: [tailwindcss()],
    server: {
      fs: {
        // Setting `allow` replaces Vite's default, so keep the project root.
        allow: [process.cwd(), packageRoot]
      }
    }
  }
});
