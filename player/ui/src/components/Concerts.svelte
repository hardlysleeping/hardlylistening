<script lang="ts">
  import { onMount } from "svelte";
  import type { ConcertQuery, ConcertResults } from "../lib/hardly/concerts";

  let { artist, load }: { artist?: string; load: (query: ConcertQuery) => Promise<ConcertResults> } = $props();
  const storageKey = "hl.concerts.location";
  let location = $state(localStorage.getItem(storageKey) ?? "");
  let mode = $state<"library" | "nearby">("library");
  let result = $state<ConcertResults>();
  let error = $state("");
  let loading = $state(false);
  let expanded = $state(false);
  let request = 0;
  const month = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  const status: Record<string, string> = { cancelled: "Cancelled", canceled: "Cancelled",
    postponed: "Postponed", rescheduled: "Rescheduled", offsale: "Off sale" };
  const visible = $derived(artist && !expanded ? result?.events.slice(0, 2) : result?.events);

  async function search(query: ConcertQuery) {
    const id = ++request;
    loading = true;
    result = undefined;
    error = "";
    try {
      const answer = await load(query);
      if (id !== request) return;
      result = answer;
      if (query.mode !== "artist") localStorage.setItem(storageKey, query.location);
    } catch (cause) {
      if (id === request) error = cause instanceof Error ? cause.message : "Concerts could not be loaded.";
    } finally {
      if (id === request) loading = false;
    }
  }

  onMount(() => {
    if (artist) void search({ mode: "artist", artist });
    else {
      const saved = localStorage.getItem(storageKey);
      if (saved) void search({ mode: "library", location: saved });
    }
    return () => { request++; };
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (location.trim()) void search({ mode, location: location.trim() });
  }
</script>

{#if !artist || visible?.length || error}
  <section class="concerts" aria-label={artist ? `${artist} concerts` : "Nearby concerts"}>
    {#if artist}
      <h2>Upcoming Concerts</h2>
    {:else}
      <form class="concerts-controls" onsubmit={submit}>
        <label>Location <input bind:value={location} placeholder="US ZIP or city, state" required maxlength="80" /></label>
        <label><span id="concert-filter-label">Show</span>
          <select bind:value={mode} aria-labelledby="concert-filter-label">
            <option value="library">Library artists</option>
            <option value="nearby">All nearby</option>
          </select>
        </label>
        <button type="submit" class="ghost">Find concerts</button>
      </form>
      {#if result?.location}<p class="hint">Within {result.radiusMiles} mi of {result.location} · next 90 days</p>{/if}
    {/if}
    {#if loading}<p class="hint" role="status">Looking up concerts…</p>{/if}
    {#if error}<p class="hint" role="status">{error}</p>{/if}
    {#if !artist && result && !result.events.length}<p class="hint">No upcoming concerts matched this search on Ticketmaster.</p>{/if}
    {#if visible?.length}
      <ul class="concert-list">
        {#each visible as show (show.id)}
          <li>
            <a class="concert-row" href={show.url} target="_blank" rel="noopener noreferrer">
              <time datetime={show.localDate}><span>{month.format(new Date(show.localDate))}</span><b>{Number(show.localDate.slice(-2))}</b></time>
              <span class="concert-copy">
                <strong>{artist ? [show.city, show.region].filter(Boolean).join(", ") || show.name : show.name}</strong>
                <small>{[show.venue, !artist && [show.city, show.region].filter(Boolean).join(", "),
                  show.localTime && clock.format(new Date(`${show.localDate}T${show.localTime}:00Z`))].filter(Boolean).join(" · ")}</small>
                {#if !artist || status[show.status]}
                  <small>{[!artist && (show.daysAway === 0 ? "Today" : show.daysAway === 1 ? "Tomorrow" : `In ${show.daysAway} days`),
                    show.distanceMiles != null && `${show.distanceMiles} mi away`, status[show.status]].filter(Boolean).join(" · ")}</small>
                {/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
      {#if artist}
        <button type="button" class="ghost" aria-expanded={expanded} onclick={() => { expanded = !expanded; }}>
          {expanded ? "Show fewer concerts" : "All Upcoming Concerts ›"}
        </button>
      {/if}
      <p class="hint">Listings from Ticketmaster{artist ? "" : " · Location data by Open-Meteo"}</p>
    {/if}
  </section>
{/if}
