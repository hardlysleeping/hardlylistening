<script lang="ts">
  import type { SocialMember } from "../lib/hardly/social";
  import type { MemberProfile, ProfilePeriod, ProfileTrack } from "../lib/hardly/member";
  import type { Library } from "../lib/library/store.svelte";
  import type { Playlist, Song } from "../lib/subsonic";
  import { incognitoIcon } from "../lib/ui/icons";
  import Cover from "./Cover.svelte";

  interface Props {
    member: SocialMember;
    library: Library;
    onclose: () => void;
    onplay: (song: Song) => void | Promise<unknown>;
    onplaylist: (id: string) => Promise<Playlist | null>;
  }
  let { member, library, onclose, onplay, onplaylist }: Props = $props();
  let data = $state<MemberProfile | null>(null);
  let error = $state("");
  let actionError = $state("");
  let busy = $state(false);
  let period = $state<ProfilePeriod>("week");
  let requestId = 0;
  let shown = $state(20);
  type Section = "listens" | "adds" | "playlists" | "votes" | "saves";
  let section = $state<Section>("listens");
  const periods: ProfilePeriod[] = ["week", "month", "year", "all"];
  const sections: { key: Section; label: string; empty: string }[] = [
    { key: "listens", label: "History", empty: "Nothing played yet." },
    { key: "adds", label: "Added", empty: "Nothing added to the library yet." },
    { key: "playlists", label: "Playlists", empty: "No playlists." },
    { key: "votes", label: "Votes", empty: "No votes yet." },
    { key: "saves", label: "Saved", empty: "Nothing saved." },
  ];
  const stats = $derived(data?.stats ?? null);
  const peak = $derived(Math.max(1, ...(stats?.histogram ?? []).map((day) => day.plays)));
  const who = $derived(data?.member ?? { ...member, role: "" });

  function symbol(icon: string): string {
    return ({ music: "♫", headphones: "🎧", star: "★", sun: "☀", moon: "☾" } as Record<string, string>)[icon] || "♫";
  }

  async function load(id: string, wanted: ProfilePeriod): Promise<void> {
    const request = ++requestId;
    busy = true;
    error = "";
    try {
      const result = await library.memberProfile(id, wanted);
      if (request === requestId) data = result;
    } catch (failure) {
      if (request === requestId) error = failure instanceof Error ? failure.message : "Profile unavailable.";
    } finally {
      if (request === requestId) busy = false;
    }
  }

  $effect(() => {
    void load(member.id, period);
    return () => { ++requestId; };
  });

  function setPeriod(next: ProfilePeriod): void {
    if (period === next) return;
    period = next;
    shown = 20;
  }

  function hours(seconds: number): string {
    const value = seconds / 3600;
    if (value >= 10) return Math.round(value) + "h";
    if (value >= 1) return value.toFixed(1) + "h";
    return Math.round(seconds / 60) + "m";
  }

  function ago(timestamp: number): string {
    if (!timestamp) return "";
    const elapsed = Math.max(0, Date.now() / 1000 - timestamp);
    if (elapsed < 60) return "Just now";
    if (elapsed < 3600) return Math.floor(elapsed / 60) + "m ago";
    if (elapsed < 86400) return Math.floor(elapsed / 3600) + "h ago";
    return Math.floor(elapsed / 86400) + "d ago";
  }

  function art(id: string) {
    return library.songs.find((song) => song.id === id)?.coverArt;
  }

  async function play(id: string): Promise<void> {
    actionError = "";
    try {
      await onplay(await library.profileSong(id));
    } catch (failure) {
      actionError = failure instanceof Error ? failure.message : "This song is unavailable in your library.";
    }
  }

  async function openPlaylist(id: string): Promise<void> {
    actionError = "";
    try {
      const playlist = await onplaylist(id);
      if (!playlist) actionError = "This playlist is unavailable in your library.";
    } catch (failure) {
      actionError = failure instanceof Error ? failure.message : "This playlist is unavailable.";
    }
  }
</script>

{#snippet songRow(song: ProfileTrack, meta: string)}
  <button type="button" class="mprow" aria-label={`Play ${song.title} by ${song.artist}`} onclick={() => void play(song.id)}>
    <span class="mpart"><Cover {library} coverArt={art(song.id)} label={song.title} /></span>
    <span class="mptext"><b>{song.title}{#if (song.incognitoPlays ?? 0) > 0}{' '}{@html incognitoIcon("Incognito play", "Includes your incognito plays")}{/if}</b><small>{song.artist}</small></span>
    <span class="mpmeta">{meta}</span>
  </button>
{/snippet}

<section class="memberpage" aria-labelledby="mpname">
  <button type="button" class="mpback" onclick={onclose}><span aria-hidden="true">‹</span>Back</button>
  <div class="mphero">
    <span class="mpface" aria-hidden="true">{symbol(who.icon)}</span>
    <div class="mpwho">
      <h2 class="mpname" id="mpname">{who.name}</h2>
      <p class="mpmore" class:admin={who.role === "admin"}>{who.role === "admin" ? "Admin" : "Member"}</p>
    </div>
  </div>
  {#if error}
    <p class="mpempty" role="alert">{error} <button type="button" class="chip small" onclick={() => void load(member.id, period)}>Retry</button></p>
  {/if}
  {#if actionError}<p class="mpempty" role="alert">{actionError}</p>{/if}
  {#if !data && busy}
    <p class="mpempty" role="status">Loading…</p>
  {:else if data}
    <div class="mptiles">
      {#each [[data.counts.listens, "plays"], [data.counts.distinctTracks, "songs"], [data.counts.adds, "added"], [data.counts.votes, "votes"]] as tile (tile[1])}
        <div class="mptile"><b>{Number(tile[0]).toLocaleString()}</b><small>{tile[1]}</small></div>
      {/each}
    </div>
    <section class="mpstats" class:busy aria-busy={busy}>
      <div class="sthead"><h4>Listening</h4>
        <div class="stperiods" role="group" aria-label="Listening period">
          {#each periods as item (item)}<button class="stp" type="button" aria-pressed={period === item} onclick={() => setPeriod(item)}>{item[0]?.toUpperCase() + item.slice(1)}</button>{/each}
        </div>
      </div>
      {#if !stats}
        <p class="stempty">Listening numbers unavailable.</p>
      {:else if !stats.totals.plays}
        <p class="stempty">No plays recorded in this period yet.</p>
      {:else}
        {#if stats.favouriteArtist}<p class="stlead">Most played <b>{stats.favouriteArtist.title}</b> — {stats.favouriteArtist.plays} plays</p>{/if}
        <div class="sttiles">
          {#each [[stats.totals.plays, "plays"], [hours(stats.totals.seconds), "listened"], [stats.totals.tracks, "songs"], [stats.totals.artists, "artists"], [stats.currentStreak, "day streak"]] as tile (tile[1])}
            <div class="sttile"><b>{tile[0]}</b><small>{tile[1]}</small></div>
          {/each}
        </div>
        {#if stats.histogram.length}
          <h5>Last {stats.histogram.length} days</h5>
          <div class="stbars" aria-hidden="true">{#each stats.histogram as day (day.day)}<i style:height={Math.max(2, Math.round(day.plays / peak * 100)) + "%"} title={`${day.day}: ${day.plays} plays`}></i>{/each}</div>
        {/if}
        <p class="stextras">
          {stats.longestStreak ? `Longest streak ${stats.longestStreak} days` : ""}
          {stats.busiestDay ? ` · Biggest day ${stats.busiestDay.day} · ${stats.busiestDay.plays} plays` : ""}
          {stats.newArtists ? ` · ${stats.newArtists} new artists` : ""}
        </p>
        {#if stats.topTracks.length}
          <h5>Top songs</h5>
          <div class="strows">
            {#each stats.topTracks.slice(0, shown) as song, i (song.id)}
              <button type="button" class="strow stsong" onclick={() => void play(song.id)} aria-label={`Play ${song.title} by ${song.artist}`}>
                <b class="strank">{i + 1}</b><span class="stname"><b>{song.title}{#if (song.incognitoPlays ?? 0) > 0}{' '}{@html incognitoIcon("Incognito play", "Includes your incognito plays")}{/if}</b><small>{song.artist}</small></span><em>{song.plays}×</em>
              </button>
            {/each}
          </div>
          {#if stats.topTracks.length > shown}<button type="button" class="stmore" onclick={() => shown = stats!.topTracks.length}>Show all {stats.topTracks.length}</button>{/if}
        {/if}
        {#each [{ title: "Top artists", ranks: stats.topArtists }, { title: "Top albums", ranks: stats.topAlbums }] as group (group.title)}
          {#if group.ranks.length}
            <h5>{group.title}</h5>
            <div class="strows">
              {#each group.ranks.slice(0, 20) as rank, i (i)}
                <div class="strow"><b class="strank">{i + 1}</b><span class="stname"><b>{rank.title}</b><small>{rank.detail}</small></span><em>{rank.plays}×</em></div>
              {/each}
            </div>
          {/if}
        {/each}
      {/if}
    </section>
    <div>
      <nav class="mpswitch" aria-label="Profile sections">
        {#each sections as item (item.key)}
          <button type="button" class="mptab" aria-pressed={section === item.key} onclick={() => section = item.key}>{item.label}<span class="mpn">{data[item.key].length}</span></button>
        {/each}
      </nav>
      {#if !data[section].length}
        <p class="mpempty">{sections.find((item) => item.key === section)?.empty}</p>
      {:else}
        <div class="mplist">
          {#if section === "playlists"}
            {#each data.playlists as playlist (playlist.id)}
              <button type="button" class="mprow" onclick={() => void openPlaylist(playlist.id)} aria-label={`Open the playlist ${playlist.title}`}>
                <span class="mptext"><b>{playlist.title}</b><small>{playlist.tracks} tracks</small></span><span class="mpmeta" aria-hidden="true">›</span>
              </button>
            {/each}
          {:else if section === "votes"}
            {#each data.votes as vote, i (i)}
              <div class="mprow mpstill"><span class="mpvote" aria-hidden="true">{vote.value > 0 ? "▲" : vote.value < 0 ? "▼" : "○"}</span><span class="mptext"><b>{vote.label}</b><small>{vote.kind}</small></span></div>
            {/each}
          {:else}
            {#each data[section] as song (song.id)}
              {@render songRow(song, section === "listens" ? `${song.plays || 1}×` : section === "adds" ? ago(song.ts) : "")}
            {/each}
          {/if}
        </div>
        {#if data[section].length >= 40}<p class="mpfoot">Showing the 40 most recent.</p>{/if}
      {/if}
    </div>
  {/if}
</section>

<style>
  .memberpage { width: 100%; min-width: 0; grid-template-columns: minmax(0, 1fr); }
  button.strow { width: 100%; background: transparent; color: inherit; border: 0; border-bottom: 1px solid #22232b; text-align: left; font: inherit; }
</style>
