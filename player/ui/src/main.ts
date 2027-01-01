import { mount } from "svelte";
// The host app's own stylesheet, as its own module: imported from here rather than from
// `app.css` because Tailwind expands its import into rules and then drops or mis-resolves the
// host sheet's own `@import url("./tokens.css") layer(tokens)` lines (see the note in app.css).
import "../../../web/styles/app.css";
import "../../../web/js/player-bg.js";
import "../../../web/js/compact-scroll.js";
import "./app.css";
import "./lib/ui/glass-menu.css";
import App from "./App.svelte";

const target = document.getElementById("app");
if (!target) throw new Error("The page has no #app element to mount into");

export default mount(App, { target });