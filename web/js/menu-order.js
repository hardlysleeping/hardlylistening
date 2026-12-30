// A server can remember more destinations than this client exposes. Leave
// unrecognised items out of the editor and preserve the native default slots.
export function ordered(keys, saved) {
  if (!Array.isArray(saved)) return keys;
  const visible = [...new Set(saved.filter(key => keys.includes(key)))];
  let i = 0;
  return keys.map(key => visible.includes(key) ? visible[i++] : key);
}

const headings = {main:"Main navigation", library:"Library sections", tools:"Library tools", layout:"View modes"};
const labels = {library:"Library", local:"On this device", activity:"Activity", kept:"Downloads",
  settings:"Settings", queue:"Queue", repo:"Repository", more:"More", playlists:"Playlists",
  artists:"Artists", albums:"Albums", songs:"Songs", favorites:"Liked", pins:"Pins", search:"Search",
  shuffle:"Shuffle", admin:"Admin tools", cards:"Cards", grid:"Covers only", list:"List"};

// Same touch and keyboard controls in the web dialog and native Settings.
export function menuEditor(root, options) {
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  };
  const status = el("p", options.note);
  status.setAttribute("role","status");
  let busy = false;
  function draw(focus) {
    root.replaceChildren(status);
    for (const [group, keys] of Object.entries(options.groups)) {
      if (keys.length < 2) continue;
      const list = ordered(keys, options.read()[group]);
      const section = el("fieldset");
      section.append(el("legend", headings[group]));
      list.forEach((key, index) => {
        const row = el("div");
        const label = options.labels?.[key] || labels[key];
        row.append(el("span",label));
        for (const step of [-1,1]) {
          const button = el("button",step < 0 ? "↑" : "↓");
          button.type = "button";
          button.dataset.move = group+"-"+key+"-"+step;
          button.ariaLabel = "Move "+label+(step < 0 ? " earlier" : " later");
          const next = index + step;
          button.disabled = next < 0 || next >= list.length;
          button.onclick = async () => {
            if (busy) return;
            busy = true;
            status.textContent = "Saving…";
            const updated = list.slice();
            [updated[index],updated[next]] = [updated[next],updated[index]];
            try {
              await options.save(group,updated);
              status.textContent = options.note;
            } catch {
              status.textContent = "Could not save this order. Try again.";
            } finally {
              busy = false;
              draw(button.dataset.move);
            }
          };
          row.append(button);
        }
        section.append(row);
      });
      root.append(section);
    }
    if (focus) {
      const button = root.querySelector('[data-move="'+focus+'"]');
      (button?.disabled ? button.parentElement.querySelector("button:enabled") : button)?.focus({preventScroll:true});
    }
  }
  draw();
  return {update(next) { options = next; if (!busy) draw(); }};
}
