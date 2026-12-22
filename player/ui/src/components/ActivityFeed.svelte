<script lang="ts">
  import type { DayItem, SocialEntry, SocialItem, SocialMember } from "../lib/hardly/social";
  import type { Library } from "../lib/library/store.svelte";
  import type { Song, Playlist } from "../lib/subsonic";
  import { incognitoIcon } from "../lib/ui/icons";
  import MemberProfile from "./MemberProfile.svelte";

  let { items, query = "", library, onplay, onplaylist }: {
    items: SocialItem[];
    query?: string;
    library: Library;
    onplay: (song: Song) => void | Promise<unknown>;
    onplaylist: (id: string) => Promise<Playlist | null>;
  } = $props();
  let selectedMember = $state<SocialMember | null>(null);
  let previousScroll = 0;

  function openMember(member: SocialMember): void {
    previousScroll = window.scrollY;
    selectedMember = member;
    window.scrollTo(0, 0);
  }

  function closeMember(): void {
    selectedMember = null;
    requestAnimationFrame(() => window.scrollTo(0, previousScroll));
  }
  let expanded = $state<Record<string, boolean>>({});
  let revealed = $state<Record<string, boolean>>({});

  function symbol(icon: string): string {
    return ({ music: "♫", headphones: "🎧", star: "★", sun: "☀", moon: "☾" } as Record<string, string>)[icon] || "♫";
  }

  function dayLabel(day: string): string {
    const at = new Date(day + "T00:00:00");
    if (Number.isNaN(at.getTime())) return day;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const nights = Math.round((today.getTime() - at.getTime()) / 86400000);
    if (nights === 0) return "Today";
    if (nights === 1) return "Yesterday";
    return at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  }

  function summary(card: DayItem): string {
    const c = card.counts;
    const parts: string[] = [];
    if (c.listen) parts.push(`${c.listen} song${c.listen === 1 ? "" : "s"} played`);
    if (c.add) parts.push(`${c.add} added`);
    if (c.playlist) parts.push(`${c.playlist} playlist${c.playlist === 1 ? "" : "s"}`);
    const other = card.groups.other ?? [];
    if (other.some((entry) => entry.kind === "join")) parts.push("joined");
    const renames = other.filter((entry) => entry.kind === "name").length;
    if (renames) parts.push(`${renames} rename${renames === 1 ? "" : "s"}`);
    return parts.join(" · ");
  }

  function timeLeft(expiresAt: number): string {
    const seconds = Math.max(0, expiresAt - Date.now() / 1000);
    return seconds >= 3600 ? `${Math.ceil(seconds / 3600)}h left` : `${Math.ceil(seconds / 60)}m left`;
  }

  function matches(item: SocialItem): boolean {
    const search = query.toLowerCase().trim();
    if (!search) return true;
    const fields = [item.member?.name];
    if (item.kind === "boost") fields.push(item.track?.title, item.track?.artist);
    else for (const entry of Object.values(item.groups).flat()) {
      fields.push(entry.title, entry.detail, entry.track?.title, entry.track?.artist);
    }
    return fields.some((field) => field?.toLowerCase().includes(search));
  }
  const shown = $derived(items.filter(matches));

  function groups(card: DayItem): { name: string; rows: SocialEntry[] }[] {
    return [
      { name: `${card.counts.listen || 0} played`, rows: card.groups.listen ?? [] },
      { name: `${card.counts.add || 0} added`, rows: card.groups.add ?? [] },
      { name: `${card.counts.playlist || 0} playlist${card.counts.playlist === 1 ? "" : "s"}`, rows: card.groups.playlist ?? [] },
      { name: "Account", rows: (card.groups.other ?? []).filter((entry) => ["join", "name"].includes(entry.kind)) },
    ].filter((group) => group.rows.length);
  }
</script>

{#if selectedMember}
  <MemberProfile member={selectedMember} {library} {onplay} {onplaylist} onclose={closeMember} />
{:else}
{#each shown as item (item.kind === "day" ? item.member.id + "|" + item.day : "boost|" + item.member?.id + "|" + item.ts)}
  {#if item.kind === "boost"}
    <div class="actrow actboost">
      <div class="actline">⚡ {#if item.member?.id}
        <button type="button" class="actwho" onclick={() => openMember(item.member!)}>{symbol(item.member.icon)} {item.member.name || "Someone"}</button>
      {:else}<span class="actwho">Someone</span>{/if} boosted <b>{item.track?.title || "a song"}</b>{item.track?.artist ? " — " + item.track.artist : ""}</div>
      <div class="acttime">Pinned at the top · {timeLeft(item.expiresAt)}</div>
    </div>
  {:else}
    {@const key = item.member.id + "|" + item.day}
    <div class="actrow actday" class:open={expanded[key]}>
      <div class="acttop">
        {#if item.member.id}
          <button class="actwho" type="button" onclick={() => openMember(item.member)}>{symbol(item.member.icon)} {item.member.name || "Someone"}</button>
        {:else}<span class="actwho">Someone</span>{/if}
        <button class="actexpand" type="button" aria-expanded={!!expanded[key]} onclick={() => expanded[key] = !expanded[key]}>
          <span class="actsum">{summary(item)}</span>
          <span class="actwhen">{dayLabel(item.day)}</span>
          <span class="actchev" aria-hidden="true">▾</span>
        </button>
      </div>
      {#if expanded[key]}
        <div class="actbody">
          {#each groups(item) as group (group.name)}
            {@const groupKey = key + "|" + group.name}
            <div class="actgroup">
              <div class="actghead">{group.name}</div>
              <ul class="actitems">
                {#each group.rows.slice(0, revealed[groupKey] ? undefined : 5) as row, index (index)}
                  <li>
                    {#if row.track}{#if row.kind === "listen" && row.incognito}{@html incognitoIcon()} {/if}<b>{row.track.title || "Untitled"}</b>{row.track.artist ? " — " + row.track.artist : ""}
                    {:else if row.kind === "join"}joined the library
                    {:else if row.kind === "name"}is now known as <b>{row.detail || "…"}</b>
                    {:else}{row.kind === "playlist_new" ? "made" : row.kind === "playlist_delete" ? "deleted" : "edited"} <b>{row.title || "a playlist"}</b>
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if group.rows.length > 5 && !revealed[groupKey]}
                <button type="button" class="actmore" onclick={() => revealed[groupKey] = true}>Show {group.rows.length - 5} more</button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{:else}
  <p class="hint">{query ? "No matching activity." : "No recent listening activity."}</p>
{/each}
{/if}

<style>
  .actexpand { display: flex; align-items: center; gap: 10px; flex: 1 1 0; min-width: 0; min-height: 28px; padding: 0; background: transparent; border: 0; text-align: left; font: inherit; }
  span.actwho { cursor: inherit; }
  @media(max-width:760px) {
    .acttop { display: block; position: relative; padding: 0; }
    .acttop .actwho {
      position: absolute; top: 11px; left: 12px; z-index: 1;
      max-width: calc(100% - 125px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .actexpand {
      display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
      gap: 4px 8px; padding: 11px 12px; width: 100%;
    }
    .actexpand .actsum { grid-column: 1 / -1; grid-row: 2; }
    .actexpand .actwhen { grid-column: 2; grid-row: 1; }
    .actexpand .actchev { grid-column: 3; grid-row: 1; }
  }
</style>
