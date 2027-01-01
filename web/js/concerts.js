/* The same server listings as the native player, through the website session. */
const ConcertViews = (() => {
  const key = "hl.concerts.location";
  let capability;
  const month = new Intl.DateTimeFormat(undefined, {month: "short", timeZone: "UTC"});
  const clock = new Intl.DateTimeFormat(undefined, {hour: "numeric", minute: "2-digit", timeZone: "UTC"});
  const statuses = new Map(Object.entries({
    canceled: "Cancelled", cancelled: "Cancelled", postponed: "Postponed",
    rescheduled: "Rescheduled", offsale: "Off sale",
  }));

  function available(){
    return capability ??= fetch("/api/v1/capabilities")
      .then(reply => reply.ok ? reply.json() : null)
      .then(data => data?.features?.discovery?.concerts === true)
      .catch(() => { capability = undefined; return false; });
  }

  async function search(query){
    const reply = await fetch("/api/v1/discovery/concerts?" + new URLSearchParams(query));
    const body = await reply.json();
    if (!reply.ok) throw new Error(body.error || "Concerts could not be loaded.");
    if (!Array.isArray(body.data?.events)) throw new Error("The server returned invalid concert listings.");
    return body.data;
  }

  function rows(events, artist){
    return `<ul class="concert-list">${events.map(show => {
      if (!/^https:\/\//i.test(show.url) || !/^\d{4}-\d{2}-\d{2}$/.test(show.localDate)) return "";
      const city = [show.city, show.region].filter(Boolean).join(", ");
      const time = show.localTime ? clock.format(new Date(`${show.localDate}T${show.localTime}:00Z`)) : "";
      const day = show.daysAway === 0 ? "Today" : show.daysAway === 1 ? "Tomorrow" : `In ${show.daysAway} days`;
      const note = [!artist && day, show.distanceMiles != null && `${show.distanceMiles} mi away`,
        statuses.get(show.status)].filter(Boolean).join(" · ");
      return `<li><a class="concert-row" href="${esc(show.url)}" target="_blank" rel="noopener noreferrer">
        <time datetime="${esc(show.localDate)}"><span>${esc(month.format(new Date(show.localDate)))}</span><b>${Number(show.localDate.slice(-2))}</b></time>
        <span class="concert-copy"><strong>${esc(artist ? city || show.name : show.name)}</strong>
          <small>${esc([show.venue, !artist && city, time].filter(Boolean).join(" · "))}</small>
          ${note ? `<small>${esc(note)}</small>` : ""}</span></a></li>`;
    }).join("")}</ul>`;
  }

  async function artist(host){
    if (!host || host.dataset.concertsReady) return;
    host.dataset.concertsReady = "1";
    if (!await available() || !host.isConnected) return;
    try {
      const {events} = await search({mode: "artist", artist: host.dataset.concertArtist});
      if (!host.isConnected || !events.length) return;
      let expanded = false;
      host.innerHTML = `<h2>Upcoming Concerts</h2><div></div>
        <button type="button" class="ghost" aria-expanded="false">All Upcoming Concerts ›</button>
        <p class="hint">Listings from Ticketmaster</p>`;
      const list = host.querySelector("div");
      const button = host.querySelector("button");
      const paint = () => {
        list.innerHTML = rows(expanded ? events : events.slice(0, 2), true);
        button.textContent = expanded ? "Show fewer concerts" : "All Upcoming Concerts ›";
        button.setAttribute("aria-expanded", String(expanded));
      };
      button.onclick = () => { expanded = !expanded; paint(); };
      paint();
      host.hidden = false;
    } catch (error) {
      host.textContent = error.message;
      host.hidden = false;
    }
  }

  function nearby(){
    const form = document.getElementById("concerts-form");
    if (!form || form.dataset.ready) return;
    form.dataset.ready = "1";
    const output = document.getElementById("concerts-list");
    const message = document.getElementById("concerts-message");
    const location = form.elements.location;
    let attempt = 0;
    async function submit(){
      const value = location.value.trim();
      if (!value) return;
      const id = ++attempt;
      output.replaceChildren();
      message.textContent = "Looking up concerts…";
      try {
        const result = await search({mode: form.elements.mode.value, location: value});
        if (id !== attempt) return;
        try { localStorage.setItem(key, value); } catch (_) {}
        message.textContent = result.events.length
          ? `Within ${result.radiusMiles} mi of ${result.location} · next 90 days`
          : "No upcoming concerts matched this search on Ticketmaster.";
        if (result.events.length) output.innerHTML = rows(result.events, false) +
          '<p class="hint">Listings from Ticketmaster · Location data by Open-Meteo</p>';
      } catch (error) {
        if (id === attempt) message.textContent = error.message;
      }
    }
    form.onsubmit = event => { event.preventDefault(); void submit(); };
    try { location.value = localStorage.getItem(key) || ""; } catch (_) {}
    if (location.value) void submit();
  }

  return {available, artist, nearby};
})();
