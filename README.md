# SupaBird for Penpot

Turn the board you designed in Penpot into a social post: the selected board is exported as an image and saved to your [SupaBird](https://supabird.io) drafts, or scheduled, without downloading a file.

**Requires a SupaBird account. SupaBird is a paid tool with a free trial.**

SupaBird is your social media growth agent. It supports all major social media platforms: X, LinkedIn, Threads, Bluesky, Instagram and TikTok.

## Install

In Penpot, open the plugin manager (`Ctrl + Alt + P`, on a Mac `⌘ + Alt + P`) and install this address:

```
https://farid18baku.github.io/supabird-penpot-plugin/manifest.json
```

## Use

1. In SupaBird, open **Profile → API & Apps** and create an API key.
2. Open the plugin in Penpot and paste the key.
3. Select one or more boards on the canvas. They become the images of your post.
4. Write the text, pick the networks, then **Save draft**, **Schedule** (next free slot or a time you choose) or **Post**.

**Disconnect** (shown when no board is selected) removes the key.

## Privacy and permissions

- The API key, the text you are writing and your network choice are kept in this browser only (the plugin's local storage in Penpot).
- The plugin talks to `api.supabird.io` and nothing else (enforced by a Content Security Policy). No analytics, no ads.
- It exports only the boards you have selected. It asks for `content:read` and `allow:localstorage`, and never changes your file.
- [Privacy policy](https://supabird.io/privacy) · [Terms](https://supabird.io/terms) · Support: [open an issue](https://github.com/Farid18baku/supabird-penpot-plugin/issues)

## Develop

Plain JavaScript with no build step. `docs/` is the whole plugin, served by GitHub Pages: `plugin.js` runs inside Penpot's plugin sandbox, `index.html` + `ui.js` are the panel, `composer/` is the SupaBird composer.

## Licence

MIT. The bundled fonts (`docs/composer/fonts`) are under the SIL Open Font License.
