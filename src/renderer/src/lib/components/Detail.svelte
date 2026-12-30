<script lang="ts">
  import { albumArtUrl, type ChartData } from '../api/enchor'
  import { artUrl } from '../../../../shared/art'
  import { msToTime, fallbackChartName, stripRichText } from '../../../../shared/format'
  import { explainIssue, type IssueSeverity } from '../../../../shared/issue-labels'
  import Icon from './Icon.svelte'
  import { diffMatrix, partMatrix, type MaxNpsEntry } from '../matrix'
  import { emptyAdvanced, type AdvancedTextField } from '../api/advanced'
  import { encore } from '../stores/bridge'
  import { globalQuery } from '../stores/global-search'
  import { browseSearch } from '../stores/search'
  import { recordVerdicts, verdicts } from '../stores/updates'
  import DiffMatrix from './DiffMatrix.svelte'
  import PreviewPane from './PreviewPane.svelte'
  import type { ChartTarget } from './Home.svelte'
  import type { ViewId } from './Sidebar.svelte'
  import type { ChartRecord } from '../../../../shared/schemas'
  import type { ChartVerdict } from '../../../../shared/updates'

  /**
   * The chart page, which since step five is no longer where a chart is looked at.
   *
   * The preview rail answers "is this the one": cover, the highway, one instrument and one
   * difficulty, three numbers about that track, and whether the chart is missing anything. It
   * carries the route here, and the only reason to take it is that the rail was not enough. So
   * this page is the reference, and everything on it is something the rail has no room for: the
   * whole grid of parts and difficulties rather than one square of it, the song.ini fields
   * nothing else shows, what the chart is made of, where it lives on disk and what identifies
   * it, and for a chart on Chorus, what scan-chart found wrong with it.
   *
   * What it deliberately no longer carries is the four stat cards, which were LENGTH, NOTES,
   * INSTRUMENTS and YEAR. The rail prints length and a note count of its own, the grid below
   * shows every note count there is and has one row per instrument, and the year is a search
   * chip and a metadata row. Four cards restating them in a larger font is the thing this step
   * was for.
   */
  let {
    target,
    onBack,
    onNavigate
  }: {
    target: ChartTarget
    onBack: () => void
    onNavigate: (id: ViewId) => void
  } = $props()

  type TabId = 'overview' | 'preview'

  const chart = $derived<ChartData | null>(target.kind === 'remote' ? target.chart : null)
  const record = $derived<ChartRecord | null>(target.kind === 'local' ? target.record : null)

  let tab = $state<TabId>('overview')
  let artFailed = $state(false)
  // Metadata match ("this song by this charter is in your library"), not an
  // exact-version match; same semantics as the Explore list badge.
  let inLibrary = $state(false)

  // Keyed on `target` rather than onMount so reopening Detail with a different
  // chart (without an intermediate unmount) still refreshes the badge.
  $effect(() => {
    const t = target
    artFailed = false
    tab = 'overview'
    inLibrary = false
    let stale = false
    if (t.kind === 'remote') {
      const c = t.chart
      encore()
        .existsByMeta([{ name: c.name, artist: c.artist, charter: c.charter }])
        .then((flags) => {
          // Target changed while the call was in flight: discard the response.
          if (!stale) inLibrary = flags[0] === true
        })
        .catch(() => {
          // Non-fatal: the badge is a best-effort enhancement.
        })
    }
    return () => {
      stale = true
    }
  })

  // Chorus version check. Explicitly NOT run on mount: one check is one request against a
  // 50-per-minute budget, and opening a chart is not the user asking to spend it.
  //
  // The verdict itself is read from the session map in stores/updates.ts, not kept here: main
  // remembers every check of the session, and a chart the Installed list already badges has an
  // answer before this view opens. Reading it costs nothing, so the card shows it at once, with
  // Check still offered for a fresh answer. `versionState` is only the lifecycle of a check run
  // from this card; a verdict on screen with the state idle is one the session already held.
  let versionState = $state<'idle' | 'checking' | 'done' | 'error'>('idle')
  let versionError = $state('')
  const versionVerdict = $derived<ChartVerdict | null>(
    record ? ($verdicts.get(record.path) ?? null) : null
  )

  $effect(() => {
    // Reset when the viewed chart changes: an in-flight check's error or spinner must not
    // outlive the chart it was about. The verdict needs no reset, being keyed on the path.
    void target
    versionState = 'idle'
    versionError = ''
  })

  async function checkVersions(): Promise<void> {
    const path = record?.path
    if (path === undefined) return
    versionState = 'checking'
    versionError = ''
    try {
      const summary = await encore().updatesCheck([path])
      // Into the shared map, so Installed badges this chart on the way back without a replay.
      recordVerdicts(summary.verdicts)
      versionState = 'done'
    } catch (err) {
      versionError = err instanceof Error ? err.message : String(err)
      versionState = 'error'
    }
  }

  const title = $derived(
    stripRichText(chart?.name ?? record?.name) ||
      (record ? fallbackChartName(record.path) : null) ||
      'Unknown chart'
  )
  // Stripped before `openArtist` sends it to Explore as well as before it is drawn. The button
  // says "search for this artist", and the artist the user read is the one the search has to
  // run: Chorus matches text, and no chart there is filed under a colour tag.
  const artist = $derived(stripRichText(chart?.artist ?? record?.artist))

  // Remote covers come from the Encore CDN, local ones from our own art cache over the
  // encore-art scheme. `artFailed` is a single flag rather than a per-md5 set because this
  // view only ever shows one chart, and the $effect above clears it when the target changes.
  const coverUrl = $derived.by<string | null>(() => {
    if (artFailed) return null
    if (chart?.albumArtMd5) return albumArtUrl(chart.albumArtMd5)
    return artUrl(record?.albumArtMd5)
  })

  /**
   * What the cover box shows when there is no cover, written the way the rail writes it.
   *
   * The page keeps a cover at all, beside the title rather than as a card of its own, because
   * below the shell's breakpoint there is no rail: a row click lands here directly, and a
   * reference page with nothing but text at the top of it is one the eye cannot place. It is
   * identification, not the artwork at a size worth looking at, which is why it is 88px.
   */
  const monogram = $derived.by(() => {
    for (const ch of title) if (/[\p{L}\p{N}]/u.test(ch)) return ch.toUpperCase()
    return ''
  })

  // One source for every notes-derived fact: the catalog stores noteCounts under the same
  // field names the API returns, so nothing below is remote-only. Undefined or empty means
  // "not read yet" for both sources, which is a different claim from "there is nothing there".
  const noteCounts = $derived(chart?.notesData?.noteCounts ?? record?.noteCounts)
  const notesRead = $derived((noteCounts ?? []).length > 0)
  const maxNps = $derived<readonly MaxNpsEntry[]>(chart?.notesData?.maxNps ?? record?.maxNps ?? [])

  /**
   * song.ini's ratings, keyed by the instrument names the note counts use.
   *
   * The catalog carries ten of these and the search API five, which is the first thing this
   * page knows that the rail does not: the rail picks one instrument and shows what that track
   * is made of, and never says the chart claims a rhythm part at 5 or a GHL bass at 2.
   *
   * `vocals`, `band` and `drumsreal` are not here. They have no note track to sit beside, so
   * they are metadata rows below rather than grid rows; see the About list.
   */
  const ratings = $derived.by<Record<string, number | null | undefined>>(() => {
    if (chart) {
      return {
        guitar: chart.diff_guitar,
        bass: chart.diff_bass,
        drums: chart.diff_drums,
        keys: chart.diff_keys
      }
    }
    if (!record) return {}
    return {
      guitar: record.diffGuitar,
      bass: record.diffBass,
      drums: record.diffDrums,
      keys: record.diffKeys,
      rhythm: record.diffRhythm,
      guitarcoop: record.diffGuitarCoop,
      guitarghl: record.diffGuitarGhl,
      bassghl: record.diffBassGhl,
      rhythmghl: record.diffRhythmGhl,
      guitarcoopghl: record.diffGuitarCoopGhl
    }
  })

  const partRows = $derived(partMatrix({ noteCounts, maxNps, ratings }))

  // The preview pane still wants the playable-tracks reading of the same data: its instrument
  // and difficulty selects must not offer a track the player cannot open. See partMatrix.
  const matrixRows = $derived(diffMatrix(noteCounts))

  /**
   * The two sentences the grid cannot write for itself, because only this file knows which of
   * the two sources the chart came from.
   *
   * "Run Scan library" is true of a catalog row and false of a chart on Chorus: scanning the
   * library would not change an unprocessed search result by one byte.
   */
  const matrixUnread = $derived(
    record
      ? "This chart's notes have not been read yet. Run Scan library to read them."
      : 'Chorus Encore has not counted this chart yet, so only the ratings its song.ini carries are known.'
  )
  const matrixEmpty = $derived(
    notesRead ? 'The notes were read and no instrument in this chart carries any.' : matrixUnread
  )

  const yearText = $derived(
    chart?.year?.trim() || (record?.year != null ? String(record.year) : '')
  )

  // Every field this renders is a song.ini string, and a charter can style any of them, so the
  // markup comes off here rather than at each of the dozen rows. The `title` tooltip on the row
  // reads the same value, so the two cannot disagree.
  const dash = (value: string | null | undefined): string => {
    const stripped = stripRichText(value)
    return stripped ? stripped : '—'
  }

  // The catalog stores scan-chart's own enum names. They are jargon on screen, since a player
  // knows the kit layouts as 4-lane / 4-lane Pro / 5-lane. An unrecognised name falls
  // through to itself rather than to a dash, so a future scan-chart value stays visible
  // instead of silently reading as "no drums".
  const DRUM_TYPE_LABELS: Record<string, string> = {
    fourLane: '4-lane',
    fourLanePro: '4-lane Pro',
    fiveLane: '5-lane'
  }

  const formatDate = (value: string | number): string => {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString()
  }

  interface AboutRow {
    label: string
    value: string
    mono?: boolean
    ellipsis?: boolean
  }

  const aboutRows = $derived.by<AboutRow[]>(() => {
    if (chart) {
      const rows: AboutRow[] = [
        { label: 'Album', value: dash(chart.album) },
        { label: 'Genre', value: dash(chart.genre) },
        { label: 'Year', value: dash(chart.year), mono: true },
        { label: 'Length', value: msToTime(chart.song_length), mono: true },
        { label: 'Charter', value: dash(chart.charter) }
      ]
      if (chart.modifiedTime) {
        rows.push({ label: 'Updated', value: formatDate(chart.modifiedTime), mono: true })
      }
      if (chart.diff_vocals != null && chart.diff_vocals >= 0) {
        rows.push({ label: 'Vocals', value: String(chart.diff_vocals), mono: true })
      }
      return rows
    }
    if (!record) return []
    const rows: AboutRow[] = [
      { label: 'Album', value: dash(record.album) },
      { label: 'Genre', value: dash(record.genre) },
      { label: 'Year', value: record.year != null ? String(record.year) : '—', mono: true },
      { label: 'Length', value: msToTime(record.songLength), mono: true },
      { label: 'Charter', value: dash(record.charter) },
      // song.ini's "unset" sentinels (-1, 16000, '') are normalized to null in the scanner,
      // so a null here means the charter left the field out. String() it only when set,
      // the same way YEAR above does. Track 0 is a real value and must not dash out.
      {
        label: 'Album track',
        value: record.albumTrack != null ? String(record.albumTrack) : '—',
        mono: true
      },
      {
        label: 'Playlist track',
        value: record.playlistTrack != null ? String(record.playlistTrack) : '—',
        mono: true
      },
      { label: 'Icon', value: dash(record.icon) },
      {
        label: 'Drum kit',
        value: dash(record.drumType && (DRUM_TYPE_LABELS[record.drumType] ?? record.drumType))
      },
      // 0 is a legitimate preview start (from the top), which msToTime renders as 0:00.
      { label: 'Preview at', value: msToTime(record.previewStartTime), mono: true },
      { label: 'Loading phrase', value: dash(record.loadingPhrase) }
    ]
    // The three ratings with no note track to sit beside, so the grid above cannot hold them.
    //
    // Vocals cannot join the E/M/H/X grid: scan-chart's instrument union excludes it, so
    // noteCounts never carries it and any grid row for it would be invented. The row's
    // PRESENCE is what says "this chart has a vocal track"; the value only reports the rating,
    // so an unrated one dashes like any other unset song.ini field. `diffVocals` is checked
    // too because rows scanned before hasVocals was stored still carry a rating.
    if (record.hasVocals || record.diffVocals != null) {
      rows.push({
        label: 'Vocals',
        value: record.diffVocals != null ? String(record.diffVocals) : '—',
        mono: true
      })
    }
    // Band and pro drums are ratings of the whole chart and of a kit layout, not of a track.
    // Drawn only when set, because unlike vocals their absence says nothing: no field of the
    // chart means "this song has a band".
    if (record.diffBand != null) {
      rows.push({ label: 'Band rating', value: String(record.diffBand), mono: true })
    }
    if (record.diffDrumsReal != null) {
      rows.push({ label: 'Pro drums rating', value: String(record.diffDrumsReal), mono: true })
    }
    return rows
  })

  /**
   * What the chart is made of, which is the half of scan-chart's reading the rail turned down.
   *
   * The rail keeps only has2xKick, and only on a drum chart, because a flag set on half of
   * Chorus separates nothing when the question is "is this the chart I want". Here the question
   * is "what am I about to play", where every one of them is a fact somebody wants: a tap-note
   * chart is a different evening from one without, and flex lanes decide whether a chart works
   * on a second controller.
   *
   * Three states, not two. A local row whose notes were never read carries `false` in all nine
   * columns by schema default, and reporting nine noes about a chart nobody has opened is the
   * misreading this guard exists to stop. On the remote side each flag is separately optional,
   * so each is judged on its own.
   */
  interface Feature {
    label: string
    state: 'yes' | 'no' | 'unknown'
  }

  const featureState = (value: boolean | undefined, known: boolean): Feature['state'] => {
    if (!known || value === undefined) return 'unknown'
    return value ? 'yes' : 'no'
  }

  const features = $derived.by<Feature[]>(() => {
    if (chart) {
      const notes = chart.notesData
      // `modchart` is a field of the result rather than of notesData, and it is sent whether or
      // not the chart was processed, so it is not gated on the notes having been read.
      const known = notes != null
      return [
        { label: 'Modchart', state: featureState(chart.modchart, true) },
        { label: '2x kick', state: featureState(notes?.has2xKick, known) },
        { label: 'Solo sections', state: featureState(notes?.hasSoloSections, known) },
        { label: 'Open notes', state: featureState(notes?.hasOpenNotes, known) },
        { label: 'Tap notes', state: featureState(notes?.hasTapNotes, known) },
        { label: 'Forced notes', state: featureState(notes?.hasForcedNotes, known) },
        { label: 'Flex lanes', state: featureState(notes?.hasFlexLanes, known) }
      ]
    }
    if (!record) return []
    const known = notesRead
    return [
      { label: 'Modchart', state: featureState(record.modchart, known) },
      { label: '2x kick', state: featureState(record.has2xKick, known) },
      { label: 'Pro drums', state: featureState(record.proDrums, known) },
      { label: '5-lane drums', state: featureState(record.fiveLaneDrums, known) },
      { label: 'Solo sections', state: featureState(record.hasSoloSections, known) },
      { label: 'Open notes', state: featureState(record.hasOpenNotes, known) },
      { label: 'Tap notes', state: featureState(record.hasTapNotes, known) },
      { label: 'Forced notes', state: featureState(record.hasForcedNotes, known) },
      { label: 'Flex lanes', state: featureState(record.hasFlexLanes, known) }
    ]
  })

  /**
   * Where the chart is and what identifies it.
   *
   * The format row is first because it is the one thing about a chart on disk that changes what
   * every other feature has to do: a folder and a `.sng` archive are both charts, and the page
   * says which this is rather than leaving the user to read it off the end of the path.
   *
   * Two hashes and not four. `folderHash` and `tempoMapHash` are Encore's own bookkeeping and
   * nothing the user can act on. These two are answers to questions people actually have: which
   * chart a recorded play belongs to, and what the Chorus check above is comparing.
   */
  interface IdentityRow {
    label: string
    value: string
    full?: string
    note?: string
  }

  const shortHash = (value: string | null): string =>
    value === null ? '—' : value.length > 14 ? `${value.slice(0, 12)}…` : value

  const identityRows = $derived.by<IdentityRow[]>(() => {
    if (chart) {
      return [
        { label: 'Source', value: 'Chorus Encore' },
        { label: 'Chart ID', value: String(chart.chartId) },
        { label: 'Pack', value: chart.packName?.trim() ? chart.packName : '—' },
        { label: 'MD5', value: shortHash(chart.md5), full: chart.md5 }
      ]
    }
    if (!record) return []
    return [
      { label: 'Format', value: record.chartType === 'sng' ? 'Archive (.sng)' : 'Folder' },
      { label: 'Path', value: record.path, full: record.path },
      { label: 'Scanned', value: formatDate(record.modifiedTime) },
      {
        label: 'Play key',
        value: shortHash(record.cloneHeroChecksum),
        full: record.cloneHeroChecksum ?? undefined,
        note: 'Clone Hero records your scores against this.'
      },
      {
        label: 'Chart hash',
        value: shortHash(record.chartHash),
        full: record.chartHash ?? undefined,
        note: 'What the Chorus check compares. Assets you add do not change it.'
      }
    ]
  })

  /**
   * What scan-chart found, as Chorus Encore already reported it on the search result.
   *
   * Nothing is requested for this: the three arrays arrive with every result, and Explore's row
   * already reduces them to one dot. The dot says a chart has problems; this says which, what
   * each one means, and how many of them there are, which is the difference between knowing a
   * chart is marked and knowing whether to download it.
   *
   * Identical codes are folded together with a count. A chart with 200 `babySustain` rows would
   * otherwise fill the page with one sentence repeated 200 times.
   *
   * `platform` decides one code: `badVideo` is breakage on Linux and a portability note
   * elsewhere. Read with a fallback because the preload exposes it synchronously and a renderer
   * test stubbing only the calls it needs has no reason to carry it; an empty string lands on
   * the "nobody has checked this platform" branch, which is the honest reading of not knowing.
   */
  interface IssueRow {
    code: string
    label: string
    meaning: string
    severity: IssueSeverity
    count: number
  }

  const SEVERITY_ORDER: Record<IssueSeverity, number> = {
    blocking: 0,
    portability: 1,
    quality: 2
  }
  const SEVERITY_WORD: Record<IssueSeverity, string> = {
    blocking: 'BREAKS',
    portability: 'PORTABILITY',
    quality: 'CRAFT'
  }

  // Only a chart whose result actually carried the arrays can be called clean. A hand-built
  // ChartData with all three absent has not been checked, and saying "nothing wrong" about it
  // would be inventing a clean bill of health.
  const issuesReported = $derived(
    chart !== null &&
      (chart.folderIssues !== undefined ||
        chart.metadataIssues !== undefined ||
        chart.notesData?.chartIssues !== undefined)
  )

  const issueRows = $derived.by<IssueRow[]>(() => {
    if (chart === null) return []
    const platform = encore()?.platform ?? ''
    const found = [
      ...(chart.folderIssues ?? []).map((i) => ({
        code: i.folderIssue,
        description: i.description
      })),
      ...(chart.metadataIssues ?? []).map((i) => ({
        code: i.metadataIssue,
        description: i.description
      })),
      ...(chart.notesData?.chartIssues ?? []).map((i) => ({
        code: i.noteIssue,
        description: i.description
      }))
    ]
    // Linear search over the rows built so far rather than a lookup table. scan-chart has a few
    // dozen codes and a chart carries a handful of them, so the search is over a list of that
    // size whatever the occurrence count is, and it keeps the output in the order it was found
    // before the sort below reorders it by severity.
    const rows: IssueRow[] = []
    for (const issue of found) {
      const seen = rows.find((row) => row.code === issue.code)
      if (seen) {
        seen.count++
        continue
      }
      const { label, meaning, severity } = explainIssue(issue.code, issue.description, platform)
      rows.push({ code: issue.code, label, meaning, severity, count: 1 })
    }
    return rows.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  })

  // Keyed by field name, not by text: two chips can legitimately carry the same
  // value (e.g. album == genre), which would break an each-key on the string.
  //
  // `field` is an advanced-search text field rather than a free string, because each chip runs a
  // search on that field. A field this page shows but the endpoint does not take would fail the
  // build here rather than clicking through to a filter nothing honours.
  const chips = $derived.by(() => {
    const out: { field: AdvancedTextField; value: string }[] = []
    // Stripped for the same reason the artist button is: the chip's text and the search it runs
    // are the same string, and it goes to Chorus, not to the local catalog.
    const charter = stripRichText(chart?.charter ?? record?.charter)
    if (charter) out.push({ field: 'charter', value: charter })
    if (yearText) out.push({ field: 'year', value: yearText })
    const album = stripRichText(chart?.album ?? record?.album)
    if (album) out.push({ field: 'album', value: album })
    const genre = stripRichText(chart?.genre ?? record?.genre)
    if (genre) out.push({ field: 'genre', value: genre })
    return out
  })

  const download = (): void => {
    if (!chart) return
    encore()
      .downloadAdd({
        md5: chart.md5,
        hasVideoBackground: chart.hasVideoBackground,
        meta: { name: chart.name, artist: chart.artist, charter: chart.charter }
      })
      .catch((err: unknown) => console.error('downloadAdd failed', err))
  }

  const openArtist = (): void => {
    if (!artist.trim()) return
    globalQuery.set(artist.trim())
    onNavigate('browse')
  }

  /**
   * Run one metadata tag as an advanced search on Explore.
   *
   * The tag replaces the whole filter set rather than joining it. "Search this charter" means
   * charts by that charter, not that charter narrowed by whatever an earlier search left behind,
   * and a chip that quietly ANDed itself onto a stale filter would answer a question nobody asked.
   *
   * Exact, because the value came out of the catalog verbatim rather than being typed. Measured
   * against the live service: a loose album match on "Utopia" also returns "Dystopia: Road to
   * Utopia" and "Black Utopia", while the exact one returns the album the user pointed at.
   *
   * The plain search term is cleared as part of this, by `applyAdvanced` rather than here:
   * `/search/advanced` ignores the term (see `searchCharts`), so emptying the box is half of the
   * one rule the store keeps, the other half being that typing a term drops the filters.
   */
  const searchTag = (field: AdvancedTextField, value: string): void => {
    const query = emptyAdvanced()
    query.text[field] = { value, exact: true, exclude: false }
    browseSearch.setAdvancedDraft(query)
    browseSearch.applyAdvanced()
    // Opened, not left to the closed panel's badge. The badge counts to one without saying one of
    // what, and arriving at a changed result set with no visible reason for it is the failure this
    // feature would otherwise introduce. Open, the panel names the field, the value and the Exact
    // tick, and is also where the user edits or drops them.
    browseSearch.setAdvancedOpen(true)
    onNavigate('browse')
  }
</script>

<div class="detail selectable">
  <div class="page">
    <header class="head">
      <!-- Back at one end and what can be done with the chart at the other, which is where
           Library keeps Scan and Import: the row every rebuilt page opens with. -->
      <div class="head-row">
        <button class="btn back" onclick={onBack}><Icon name="chevron-left" size={14} />Back</button
        >
        <div class="actions">
          <button class="btn" onclick={() => (tab = 'preview')}>Preview</button>
          {#if chart}
            {#if inLibrary}
              <button class="btn owned" disabled><Icon name="check" size={14} />In library</button>
            {:else}
              <button class="btn primary" onclick={download}>Download</button>
            {/if}
          {/if}
        </div>
      </div>
      <div class="ident">
        {#if coverUrl}
          <!-- A cached cover can 404 if the art file was swept while this view is open. -->
          <img class="art" src={coverUrl} alt="Album art" onerror={() => (artFailed = true)} />
        {:else}
          <div class="art placeholder" aria-hidden="true">{monogram}</div>
        {/if}
        <div class="names">
          <h1>{title}</h1>
          {#if artist.trim()}
            <button class="artist" onclick={openArtist} title="Search charts by {artist}">
              {artist}
            </button>
          {/if}
          {#if chips.length > 0 || inLibrary}
            <div class="chips">
              <!-- aria-label rather than the bare value: "Numbuh681" does not tell anyone what the
                   control does, and naming the field says which of the four searches this is. The
                   visible text is inside the label, so the two do not disagree. -->
              {#each chips as chip (chip.field)}
                <button
                  class="chip tag"
                  aria-label="Search charts with {chip.field} {chip.value}"
                  title="Search charts with {chip.field} {chip.value}"
                  onclick={() => searchTag(chip.field, chip.value)}
                >
                  {chip.value}
                </button>
              {/each}
              {#if inLibrary}
                <span class="chip lib">In library</span>
              {/if}
            </div>
          {/if}
        </div>
      </div>
    </header>

    <!-- A tablist, not site navigation: <nav> can't carry role="tablist". -->
    <div class="tabs" role="tablist">
      <button
        class="tab"
        role="tab"
        id="tab-overview"
        aria-controls="panel-overview"
        aria-selected={tab === 'overview'}
        onclick={() => (tab = 'overview')}
      >
        Overview
      </button>
      <button
        class="tab"
        role="tab"
        id="tab-preview"
        aria-controls="panel-preview"
        aria-selected={tab === 'preview'}
        onclick={() => (tab = 'preview')}
      >
        Preview
      </button>
    </div>

    {#if tab === 'overview'}
      <div class="cols" role="tabpanel" id="panel-overview" aria-labelledby="tab-overview">
        <!-- First on the page and in its own slot, because it is the thing the rail sent the user
             here for: the rail shows one instrument at one difficulty, and this is all of them at
             once with what each track is made of. The slot is what the two container queries below
             move; the grid itself never has to know where it landed. -->
        <div class="slot grid-slot">
          <DiffMatrix rows={partRows} empty={matrixEmpty} unread={matrixUnread} />
        </div>

        <div class="slot col-a">
          <section class="card about">
            <h2>About</h2>
            <dl>
              {#each aboutRows as row (row.label)}
                <div class="about-row">
                  <dt>{row.label}</dt>
                  <dd class:mono={row.mono} class:ellipsis={row.ellipsis} title={row.value}>
                    {row.value}
                  </dd>
                </div>
              {/each}
            </dl>
          </section>

          <section class="card idents">
            <h2>{chart ? 'On Chorus' : 'On disk'}</h2>
            <dl>
              {#each identityRows as row (row.label)}
                <div class="ident-row">
                  <dt>{row.label}</dt>
                  <dd class="mono ellipsis" title={row.full ?? row.value}>{row.value}</dd>
                  {#if row.note}
                    <p class="ident-note">{row.note}</p>
                  {/if}
                </div>
              {/each}
            </dl>
          </section>
        </div>

        <div class="slot col-b">
          <section class="card feats">
            <h2>What is in the chart</h2>
            <ul>
              {#each features as feature (feature.label)}
                <li class="feat" data-state={feature.state}>
                  <span class="dot" aria-hidden="true"></span>
                  <span class="feat-label">{feature.label}</span>
                  <!-- The word, not only the dot: colour is the second signal here and never the
                       only one, and "unknown" has no colour that could carry it on its own. -->
                  <span class="feat-state">
                    {feature.state === 'yes' ? 'Yes' : feature.state === 'no' ? 'No' : 'Unknown'}
                  </span>
                </li>
              {/each}
            </ul>
          </section>

          {#if record}
            <section class="card versions">
              <div class="versions-head">
                <h2>Chorus version</h2>
                <button class="btn" onclick={checkVersions} disabled={versionState === 'checking'}>
                  {versionState === 'checking' ? 'Checking…' : 'Check'}
                </button>
              </div>

              <!-- Idle copy only when there is nothing to show. A verdict the session already holds
                   renders through the same branches a fresh check does; while a re-check is in
                   flight the old verdict stays up rather than blanking the card. -->
              {#if versionState === 'idle' && versionVerdict === null}
                <p class="version-note">
                  Asks Chorus Encore whether it has a different version of this chart.
                </p>
              {:else if versionState === 'error'}
                <p class="version-note error">{versionError}</p>
              {:else if versionVerdict?.kind === 'current'}
                <p class="version-note">
                  Chorus Encore serves these exact notes. Nothing to update.
                </p>
              {:else if versionVerdict?.kind === 'unknown'}
                <p class="version-note">
                  Chorus Encore has no chart by this charter under this title. It may be a private
                  chart, or renamed since.
                </p>
              {:else if versionVerdict?.kind === 'alternate'}
                <!-- Deliberately "different", not "newer". Chorus exposes nothing that orders two
                     uploads of a chart, so claiming one supersedes the other would be inventing a
                     fact; the note counts and dates below are what the user judges on. -->
                <p class="version-note">
                  Chorus Encore has a different version of this chart by the same charter. Your copy
                  has
                  {(record.noteCounts ?? []).reduce((sum, n) => sum + n.count, 0)} notes.
                </p>
                {#each versionVerdict.alternates as alt (alt.chartId)}
                  <div class="version-row">
                    <span class="mono version-notes">{alt.noteCount} notes</span>
                    <span class="mono version-date">
                      {alt.modifiedTime ? alt.modifiedTime.slice(0, 10) : '—'}
                    </span>
                  </div>
                {/each}
                <p class="version-note">
                  Downloading it adds a second copy. Your current chart, and any art, video or
                  lyrics you added to it, is left untouched.
                </p>
              {/if}
            </section>
          {/if}

          {#if issuesReported}
            <section class="card issues">
              <h2>What Chorus found</h2>
              {#if issueRows.length === 0}
                <p class="issue-none">
                  Chorus Encore ran scan-chart over this chart and found nothing wrong with it.
                </p>
              {:else}
                <ul>
                  {#each issueRows as issue (issue.code)}
                    <li class="issue" data-severity={issue.severity}>
                      <div class="issue-head">
                        <span class="issue-label">{issue.label}</span>
                        {#if issue.count > 1}
                          <span class="issue-count mono">{issue.count}×</span>
                        {/if}
                        <span class="issue-sev mono">{SEVERITY_WORD[issue.severity]}</span>
                      </div>
                      <p class="issue-meaning">{issue.meaning}</p>
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>
          {/if}
        </div>
      </div>
    {:else}
      <!-- Mounted only while the Preview tab is active: unmounting unregisters the
           viewport, which closes the preview (playback is view-bound). -->
      <div role="tabpanel" id="panel-preview" aria-labelledby="tab-preview">
        <PreviewPane {target} instruments={matrixRows} />
      </div>
    {/if}
  </div>
</div>

<style>
  /**
   * The page measures itself, not the window.
   *
   * Its column is the window less the sidebar, and less the chart panel's 374px wherever a
   * chart is selected and the window is over 1120px: 908px at a 1120px window and 535px at a
   * 1121px one. A media query cannot express "this column is narrow" across that jump, since
   * the same window width means two different things on either side of it. A container query
   * asks the box itself, which is the only question with one answer.
   *
   * The container is the root and the inset is on the box inside it, because a query cannot
   * restyle the box it measures and the inset has a step of its own: it is Library's, at both
   * of Library's widths, so the page starts where the list the user came from started.
   */
  .detail {
    container-type: inline-size;
    container-name: detail;
  }
  .page {
    padding: 18px 24px 26px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  @container detail (max-width: 769px) {
    .page {
      padding-left: 16px;
      padding-right: 16px;
    }
  }
  .mono {
    font-family: var(--font-mono);
  }

  /* Header */
  .head {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .head-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
  }
  /* The one button shape Library and Settings use: 28px, quiet, on the popover's ground. */
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    height: 28px;
    padding: 0 10px;
    background: var(--ground-4);
    border: 1px solid var(--border-2);
    border-radius: var(--radius-sm);
    color: var(--text-1);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
    white-space: nowrap;
    cursor: pointer;
    transition:
      background var(--t-fast) var(--ease),
      filter var(--t-fast) var(--ease);
  }
  .btn:hover:not(:disabled) {
    background: var(--ground-5);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* The chevron has its own side bearing, so the button gives up 3px of padding on that side to
     keep the glyph the same distance from the edge as the word is from the other one. */
  .btn.back {
    padding-left: 7px;
    gap: 3px;
  }
  .btn.primary {
    background: var(--accent-grad);
    border-color: transparent;
    color: var(--on-accent);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--accent-grad);
    filter: brightness(1.12);
  }
  /* Where Download would be, saying why it is not: a statement and not a control, so it is
     drawn as text with Explore's own tick and is not dimmed the way a refused button is. */
  .btn.owned,
  .btn.owned:disabled {
    background: transparent;
    border-color: transparent;
    color: var(--text-2);
    opacity: 1;
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  .ident {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  /* 88px, the rail's own cover step. Identification rather than artwork: the 320px card this
     replaces put the cover above the difficulty grid in the narrow column, which spent a third
     of the first screen on the one thing the rail was already showing. */
  .art {
    width: 88px;
    height: 88px;
    flex-shrink: 0;
    display: block;
    object-fit: cover;
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
    background: var(--ground-2);
  }
  .art.placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--fs-display);
    line-height: var(--lh-flat);
    font-weight: 600;
    color: var(--text-3);
  }
  .names {
    min-width: 0;
  }
  h1 {
    font-size: var(--fs-display);
    font-weight: 700;
    line-height: var(--lh-display);
    letter-spacing: var(--ls-tight);
    color: var(--text-1);
    /* Three lines, then an ellipsis. A chart title is free text out of song.ini and the longest
       of them will otherwise push the grid off the first screen on its own. */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  .artist {
    margin-top: 2px;
    max-width: 100%;
    background: none;
    border: 0;
    padding: 0;
    font-family: var(--font-ui);
    font-size: var(--fs-emphasis);
    color: var(--text-2);
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color var(--t-fast) var(--ease);
  }
  .artist:hover {
    color: var(--accent-hi);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 10px;
  }
  .chip {
    border: 1px solid var(--border-1);
    border-radius: 999px;
    padding: 2px 10px;
    font-size: var(--fs-secondary);
    line-height: var(--lh-snug);
    color: var(--text-2);
    background: var(--ground-3);
  }
  /* A <button> inherits none of the page's font and brings its own, so the family is restated
     here; everything else the .chip rule above already sets applies to either element. */
  .chip.tag {
    font-family: var(--font-ui);
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .chip.tag:hover {
    color: var(--text-1);
    border-color: var(--border-2);
  }
  /* Not a search, so not a pill to press: the same words with no box round them. */
  .chip.lib {
    border-color: transparent;
    background: none;
    color: var(--text-3);
    padding-left: 4px;
  }

  /* Tabs: Library's, so the two controls that switch what a page shows are one control. */
  .tabs {
    display: flex;
    gap: 4px;
  }
  .tab {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-2);
    font-family: var(--font-ui);
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-flat);
    white-space: nowrap;
    cursor: pointer;
    transition:
      color var(--t-fast) var(--ease),
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .tab:hover {
    color: var(--text-1);
  }
  .tab[aria-selected='true'] {
    border-color: var(--border-2);
    background: var(--ground-4);
    color: var(--text-1);
  }

  /* Overview layout */
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    align-items: start;
  }
  .slot {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  /**
   * Three arrangements, and the middle one exists because of a measurement.
   *
   * The grid's rating column and its four squares are fixed at 78 and 62px, so the instrument
   * column is whatever is left, and "Guitar co-op" needs about 115px of it. That puts the grid's
   * floor at roughly 443px. Splitting the page in two at 1.3 to 1 gives the left column less than
   * that until the page itself is about 843px wide, and a 1440px window is 773px: measured at
   * that width with the grid in the left column, five of ten instrument names ellipsised, the
   * tightest at 72px. So between 700 and 850 the grid takes the full width and only the cards
   * below it split, and above 850 it moves into the left column with room to spare.
   *
   * Those are widths of the columns' own box. The query is asked of the root, which is that
   * box plus the inset, so the two numbers below are 732 and 898: 700 plus the 32px of inset a
   * root under 770px has, and 850 plus the 48px a wider one has.
   *
   * Every placement is explicit rather than left to auto-flow, because auto-flow would put the
   * second column of cards on a new row the moment the grid stopped spanning.
   */
  @container detail (min-width: 732px) {
    .cols {
      grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
    }
    .grid-slot {
      grid-column: 1 / -1;
      grid-row: 1;
    }
    .col-a {
      grid-column: 1;
      grid-row: 2;
    }
    .col-b {
      grid-column: 2;
      grid-row: 2;
    }
  }
  @container detail (min-width: 898px) {
    .grid-slot {
      grid-column: 1;
    }
    .col-b {
      grid-row: 1 / span 2;
    }
  }
  /* Insights' card: one ground, one hairline, 16px of padding and no shadow. A page of cards
     that each cast one reads as a stack of dialogs. */
  .card {
    padding: 14px 16px;
    background: var(--ground-3);
    border: 1px solid var(--border-1);
    border-radius: var(--radius);
  }
  h2 {
    margin-bottom: 6px;
    font-size: var(--fs-secondary);
    font-weight: 600;
    line-height: var(--lh-tight);
    color: var(--text-2);
  }
  .about-row {
    display: grid;
    /* Sized for the longest label, "Pro drums rating", which is 104px at --fs-secondary. */
    grid-template-columns: 116px minmax(0, 1fr);
    gap: 10px;
    align-items: baseline;
    padding: 6px 0;
    border-bottom: 1px solid var(--border-1);
  }
  .about-row:last-child,
  .ident-row:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }
  dt {
    font-size: var(--fs-secondary);
    color: var(--text-3);
  }
  dd {
    font-size: var(--fs-secondary);
    color: var(--text-1);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  dd.ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-2);
  }

  /* What is in the chart */
  .feats ul {
    list-style: none;
  }
  .feat {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 0;
    font-size: var(--fs-secondary);
    color: var(--text-2);
  }
  .feat-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .feat-state {
    color: var(--text-3);
  }
  /* A yes is the row somebody is scanning for, so it is the one that is lifted: the label and
     the word both, where a no and an unknown stay back. */
  .feat[data-state='yes'] .feat-label,
  .feat[data-state='yes'] .feat-state {
    color: var(--text-1);
  }
  .feat[data-state='yes'] .feat-state {
    font-weight: 600;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--text-3);
  }
  .feat[data-state='yes'] .dot {
    background: var(--accent);
  }
  /* A no is not a fault and gets no colour for one. Half these flags are absent from most
     charts, and an amber row nine times over would read as nine things to fix. */
  .feat[data-state='no'] .dot {
    background: var(--ground-5);
  }
  .feat[data-state='unknown'] .dot {
    background: var(--ground-5);
    border: 1px solid var(--border-2);
  }

  /* On disk / on Chorus */
  .ident-row {
    display: grid;
    grid-template-columns: 116px minmax(0, 1fr);
    gap: 2px 10px;
    align-items: baseline;
    padding: 6px 0;
    border-bottom: 1px solid var(--border-1);
  }
  .idents dd {
    font-size: var(--fs-caption);
  }
  /* Under the value and in its column: the note is about the value, and starting it under the
     label put a sentence across the whole card for the sake of one hash. */
  .ident-note {
    grid-column: 2;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }

  .versions {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .versions-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .versions-head h2 {
    margin-bottom: 0;
  }
  .version-note {
    margin: 0;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  /* Settings' mark for a refusal: a rule down the edge and not coloured text, which would have
     to clear contrast on this card in every theme. */
  .version-note.error {
    padding-left: 10px;
    border-left: 2px solid var(--danger);
    color: var(--text-1);
    overflow-wrap: anywhere;
  }
  .version-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    font-size: var(--fs-caption);
    color: var(--text-2);
  }
  .version-date {
    color: var(--text-3);
  }

  /* What Chorus found */
  .issues ul {
    list-style: none;
  }
  .issue {
    padding: 6px 0;
    border-bottom: 1px solid var(--border-1);
  }
  .issue:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }
  .issue-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .issue-label {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-secondary);
    color: var(--text-1);
  }
  .issue-count {
    font-size: var(--fs-caption);
    color: var(--text-3);
    flex-shrink: 0;
  }
  .issue-sev {
    flex-shrink: 0;
    font-size: var(--fs-caption);
    letter-spacing: var(--ls-caps);
    color: var(--text-3);
  }
  .issue[data-severity='blocking'] .issue-sev {
    color: var(--danger);
  }
  .issue[data-severity='portability'] .issue-sev {
    color: var(--warning);
  }
  .issue-meaning {
    margin-top: 2px;
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
  .issue-none {
    font-size: var(--fs-caption);
    line-height: var(--lh-snug);
    color: var(--text-3);
  }
</style>
