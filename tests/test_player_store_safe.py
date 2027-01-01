"""P4: the player is a Subsonic client, and the build is where that is proved.

The old promise (PLAYER-007) was asserted over `player/assemble.mjs`'s output, because that
assembler was how the player was built from `web/`. Neither exists any more: the window loads the
Svelte build in `player/ui/dist`, and the old shell is gone. A promise about a build that no
longer ships proves nothing, so every assertion here is made **over the tree the window loads**
and over the sources that produce it.

Six claims, and the way each is derived rather than remembered:

  * **The window loads that build.** `tauri.conf.json` names `../ui/dist` as its front end, and
    every file the entry document asks for resolves inside the tree. A dangling reference is how
    a missing module ships as a blank window.
  * **The build names no private API path, except the two social reads and the anonymous
    cover capability.** The player talks
    Subsonic (`/rest/…`) to whatever server it was given; this server's own `/api/…` routes are
    not part of that contract, and a player that knew them would be a second client of one
    implementation. Social is the one exception, on purpose and narrow: the capability document
    and the activity feed (`sdk/capabilities.py`, `sdk/social.py`), both public reads, both
    derived at test time, plus the anonymous digest cover route (`httpd/gate.py`) that iOS
    needs to fetch lock-screen artwork outside the page session. Everything else — every Repository route `api/v1.py` registers, every
    social write, every acquisition endpoint in `web/js/repo-discovery.js` — stays forbidden.
  * **No retired offline or acquisition machinery survives.** The ten `offline_*` commands, `downloadUrl`,
    the `/download` route, and the old shell modules are named in a list and searched for in the
    build, in `player/ui/src` and in `player/src-tauri/src`; the module files themselves must not
    exist. The bare word "downloaded" is not on the list: it is prose on the connect screen and
    nothing to do with a feature.
  * **No acquisition vocabulary.** A phrase list, not the word "download": the phrases that
    describe turning a source page into a library file.
  * **The `/rest/` surface is named and pinned.** Every Subsonic endpoint the page calls or
    Rust requests is in one allowlist; `uploadHardlyImport` is the sole Rust-only route and the
    build never names it.
  * **The local library is ids, not locations.** The ten `local_*` commands take only Tauri
    handles plus a track, source or account id — never a path, URL, host, bookmark or secret —
    and the page-facing shapes carry display metadata, not catalog columns.

A negative control copies the build, plants one of each problem, and requires the audit to report
them — an audit that cannot fail is not evidence.
"""
import json
import posixpath
import re
import shutil
import tempfile
import unittest
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1]
PLAYER = APP_DIR / 'player'
UI = PLAYER / 'ui'
DIST = UI / 'dist'
SHELL = PLAYER / 'shell'
TAURI = PLAYER / 'src-tauri'
RUST = TAURI / 'src'
IOS = TAURI / 'ios'
#: The kept-copies module, read by the boundary test: a keep command takes an id, not an address.
KEEP = RUST / 'keep.rs'
#: The local-library modules: catalogue commands and the one Rust-side upload route.
LOCAL_LIBRARY = RUST / 'local_library.rs'
LOCAL_UPLOAD = RUST / 'local_upload.rs'
CONFIG = TAURI / 'tauri.conf.json'
MODULE = APP_DIR / 'web' / 'js' / 'repo-discovery.js'
API_SOURCE = APP_DIR / 'api' / 'v1.py'
#: The HTTP surface: the composition root plus the adapter package (P7). A route is answered by
#: one or the other, so the liveness check reads both rather than guessing which file moved.
HTTP_SOURCES = [APP_DIR / 'server.py'] + sorted((APP_DIR / 'httpd').rglob('*.py'))
CAPABILITIES_SOURCE = APP_DIR / 'sdk' / 'capabilities.py'
SOCIAL_SOURCE = APP_DIR / 'sdk' / 'social.py'

TEXT_SUFFIXES = {'.html', '.htm', '.js', '.mjs', '.css', '.json', '.svg', '.txt'}
#: One Repository route as `api/v1.py` writes it. Only the name is captured; the path is rebuilt.
REPO_ROUTE = re.compile(r'/api/v1/repo/([a-z]+)')
#: How a built file could name an endpoint: the path itself, or a prefix it is built from.
API_PATH = re.compile(r'/api/[A-Za-z0-9_./%${}+=&?-]*')
#: One named `/rest/<view>` path, as a comment, URL or planted literal could spell it.
REST_PATH = re.compile(r'/rest/([A-Za-z0-9]+)')
#: The Subsonic endpoints the player may name. `uploadHardlyImport` is the one Rust-only route.
EXPECTED_REST_ENDPOINTS = (
    'commentHardlyShare', 'commentHardlySocial', 'createBookmark', 'createHardlyShare',
    'createPlaylist', 'deleteBookmark', 'getAlbum', 'getAlbumList2', 'getArtist',
    'getArtists', 'getBookmarks', 'getCoverArt', 'getHardlyActivity', 'getHardlyConcerts',
    'getHardlyHistory', 'getHardlyIncognito', 'getHardlyMemberProfile', 'getHardlyMenus', 'getHardlyPins', 'getHardlyShare',
    'getHardlySocial', 'getLyricsBySongId', 'getNowPlaying', 'getOpenSubsonicExtensions',
    'getPlayQueue', 'getPlaylist', 'getPlaylists', 'getRandomSongs', 'getSong',
    'getStarred2', 'likeHardlyShareComment', 'likeHardlySocialComment', 'ping',
    'savePlayQueue', 'scrobble', 'search3', 'setHardlyIncognito', 'setHardlyMenus', 'setHardlyPin',
    'star', 'stream', 'unstar', 'updatePlaylist', 'uploadHardlyImport',
    'voteHardlyShare', 'voteHardlySocial',
)
#: What the local-library commands may take beyond Tauri handles.
EXPECTED_LOCAL_COMMANDS = {
    'local_status': set(),
    'local_list': {'app', 'state'},
    'local_refresh': {'app', 'state'},
    'local_add_files': {'app', 'state'},
    'local_add_folder': {'app', 'state'},
    'local_remove': {'app', 'state', 'track_id'},
    'local_remove_source': {'app', 'state', 'source_id'},
    'local_source': {'app', 'state', 'track_id'},
    'local_cover': {'app', 'state', 'track_id'},
    'local_upload': {'app', 'state', 'registry', 'vault', 'account_id', 'track_id'},
}
#: Parameter names that would let the page point a command at a location or credential.
BANNED_LOCAL_PARAMETERS = (
    'url', 'origin', 'address', 'host', 'path', 'dir', 'folder', 'bookmark',
    'label', 'file', 'secret', 'token', 'password', 'credential', 'location',
)
#: The social reads' own constants, as the server declares them.
SOCIAL_PATH = re.compile(r"^(CAPABILITIES_PATH|ACTIVITY_PATH)\s*=\s*'([^']+)'", re.MULTILINE)
#: Social routes that are a member's read or write. The player holds no member session, so a
#: build that named one of these would be reaching for a credential it does not have.
MEMBER_ROUTES = ('/api/boost', '/api/social', '/api/member',
                 '/api/v1/social/comments', '/api/v1/social/summary')
#: The server's anonymous cover capability: the 32-char digest is the secret, so a phone's
#: lock-screen artwork fetch can use it outside the page's cookie jar. Validated live below.
PUBLIC_ART_ROUTE = '/api/art/'
TRAILING = '.,;:)]}>"\'`…'
#: A player must not carry any of these. Deliberately not the bare word "download": the connect
#: screen says "nothing is downloaded here", which is true and is not machinery.
OFFLINE_MACHINERY = (
    'offline_manifest',
    'offline_begin',
    'offline_write',
    'offline_commit',
    'offline_pin',
    'offline_touch',
    'offline_stat',
    'offline_read',
    'offline_delete',
    'offline_free',
    'downloadUrl',
)
#: Files that were the feature. Their absence is the claim; a name in a list is not enough.
GONE = (
    'src-tauri/src/offline.rs',
    'shell/offline.js',
    'shell/api-bridge.js',
    'assemble.mjs',
)
#: Acquisition's own vocabulary: the phrases that describe turning a source page into a file in
#: a library. Deliberately not the bare word "download" — see the module docstring.
ACQUISITION_VOCABULARY = (
    'download to library',
    'download to your library',
    'download album',
    'download this album',
    'download track',
    'download song',
    'queue for download',
    'queue it for download',
    'joins your library',
    'add to your downloads',
)


def read(path):
    return Path(path).read_text(errors='replace')


def tree_files(root):
    return sorted(path.relative_to(root).as_posix()
                  for path in Path(root).rglob('*') if path.is_file())


def api_needles(text):
    """Every `/api/…` path a body of code names, cut at an interpolation or a query string."""
    found = set()
    for match in API_PATH.finditer(text):
        raw = match.group(0).rstrip(TRAILING)
        for cut in (raw.find('${'), raw.find('?')):
            if cut > 0:
                raw = raw[:cut]
        if raw.startswith('/api/') and len(raw) > len('/api/'):
            found.add(raw)
    return found


def repo_routes():
    """Every Repository route `api/v1.py` registers, read from its own table."""
    return tuple(sorted('/api/v1/repo/' + name for name in REPO_ROUTE.findall(read(API_SOURCE))))


def acquisition_needles():
    return api_needles(read(MODULE))


def production_source(text):
    """A Rust file's non-test part, so endpoint names in fixtures do not widen the allowlist."""
    return re.split(r'\n#\[cfg\(test\)\]\s*mod\b', text, maxsplit=1)[0]


def swift_problems(text):
    """Store-safe problems in one Swift source, by the same rules as the built page."""
    problems = []
    for token in OFFLINE_MACHINERY:
        if token in text:
            problems.append(f'carries offline/download machinery: {token}')
    if '/download' in text:
        problems.append('carries a download route')
    lowered = re.sub(r'download (?:album|song) for offline', '', text.lower())
    for phrase in ACQUISITION_VOCABULARY:
        if phrase in lowered:
            problems.append(f'carries acquisition vocabulary: "{phrase}"')
    return problems


def request_url_endpoints(text):
    """String literals passed to `request_url(...)`, scanning balanced call arguments."""
    found = set()
    for match in re.finditer(r'request_url\s*\(', text):
        start = match.end() - 1
        depth = 0
        index = start
        in_string = False
        escaped = False
        while index < len(text):
            char = text[index]
            if in_string:
                if escaped:
                    escaped = False
                elif char == '\\':
                    escaped = True
                elif char == '"':
                    in_string = False
            else:
                if char == '"':
                    in_string = True
                elif char == '(':
                    depth += 1
                elif char == ')':
                    depth -= 1
                    if depth == 0:
                        break
            index += 1
        arguments = text[start + 1:index]
        found |= set(re.findall(r'"([A-Za-z][A-Za-z0-9]{1,63})"', arguments))
    return found


def ui_rest_endpoints():
    """Every endpoint the page's client calls or builds a URL for, from its own sources."""
    found = set()
    for path in sorted((UI / 'src').rglob('*')):
        if not path.is_file() or path.suffix not in ('.ts', '.svelte'):
            continue
        if 'node_modules' in path.parts or 'test' in path.name:
            continue
        text = read(path)
        found |= set(re.findall(r'#call\("([A-Za-z0-9]+)"', text))
        found |= set(re.findall(r'\.url\("([A-Za-z0-9]+)"', text))
    return found


def rust_rest_endpoints():
    """Every endpoint Rust itself requests, from non-test code."""
    found = set()
    for path in sorted(RUST.rglob('*.rs')):
        found |= request_url_endpoints(production_source(read(path)))
    return found


def argument_names(arguments):
    """Parameter names of one Rust signature, splitting commas outside generic brackets."""
    parts = []
    depth = 0
    current = []
    for char in arguments:
        if char in '<([{':
            depth += 1
        elif char in '>)]}':
            depth -= 1
        if char == ',' and depth == 0:
            part = ''.join(current).strip()
            current = []
            if part:
                parts.append(part)
        else:
            current.append(char)
    tail = ''.join(current).strip()
    if tail:
        parts.append(tail)
    names = []
    for part in parts:
        head = part.split(':', 1)[0].strip()
        if head.startswith('mut '):
            head = head[4:].strip()
        names.append(head)
    return names


def social_routes():
    """The only HardlyListening paths the player may name, read from the server's sources.

    Two, both reads: the public capability document and the activity feed. They are derived by
    reading `sdk/capabilities.py` and `sdk/social.py` rather than by trusting the player, and
    each is checked to be live — the document answered by the HTTP layer (`server.py` or a module
    in `httpd/`), the feed in `api/v1.py`'s route table — so the allowance cannot grow a route the
    server does not have.
    """
    declared = dict(SOCIAL_PATH.findall(read(CAPABILITIES_SOURCE) + '\n' + read(SOCIAL_SOURCE)))
    if set(declared) != {'CAPABILITIES_PATH', 'ACTIVITY_PATH'}:
        raise AssertionError(f'the social path constants moved or were renamed: {declared}')
    allowed = {declared['CAPABILITIES_PATH'], declared['ACTIVITY_PATH']}
    if not any(declared['CAPABILITIES_PATH'] in read(path) for path in HTTP_SOURCES):
        raise AssertionError('sdk/capabilities.py names a document the HTTP layer does not answer')
    if declared['ACTIVITY_PATH'] not in read(API_SOURCE):
        raise AssertionError('sdk/social.py names a feed api/v1.py does not register')
    if not any(PUBLIC_ART_ROUTE in read(path) for path in HTTP_SOURCES):
        raise AssertionError('the anonymous cover route moved or was removed')
    allowed.add(PUBLIC_ART_ROUTE)
    return allowed


def references(document):
    """The files one document asks the WebView to load, as tree-relative paths."""
    wanted = []
    for match in re.finditer(r'<(?:script|link)\b[^>]*>', document, re.IGNORECASE):
        for attribute in re.finditer(
                r'\b(?:src|href)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))',
                match.group(0), re.IGNORECASE):
            value = next(group for group in attribute.groups() if group is not None)
            if (not value or value.startswith(('#', '//'))
                    or re.match(r'^[a-z][a-z0-9+.-]*:', value, re.IGNORECASE)):
                continue
            path = value.split('#')[0].split('?')[0]
            if path:
                wanted.append(posixpath.normpath(path.lstrip('/')))
    return wanted


def audit(root, allowed=()):
    """Everything wrong with one built tree, as sentences. Empty means the build is clean.

    `allowed` is the social whitelist; everything else under `/api/` is a problem.
    """
    root = Path(root)
    allowed = set(allowed)
    rest_allowed = ui_rest_endpoints()
    problems = []
    files = tree_files(root)
    present = set(files)

    for rel in files:
        if Path(rel).suffix not in TEXT_SUFFIXES:
            continue
        text = read(root / rel)
        for needle in sorted(api_needles(text) | set(repo_routes())):
            if needle in text and needle not in allowed:
                problems.append(f'{rel} names the private API path {needle}')
        for match in REST_PATH.finditer(text):
            if match.group(1) not in rest_allowed:
                problems.append(
                    f'{rel} names a /rest/ endpoint outside the player allowlist: {match.group(1)}')
        if 'uploadHardlyImport' in text:
            problems.append(f'{rel} names the Rust-only upload route uploadHardlyImport')
        for token in OFFLINE_MACHINERY:
            if token in text:
                problems.append(f'{rel} carries offline/download machinery: {token}')
        if '/download' in text:
            problems.append(f'{rel} carries a download route')
        # Offline copies of playable Subsonic songs are an explicit player capability.
        # Exempt only these complete button labels; acquisition routes/commands remain banned.
        lowered = re.sub(r'download (?:album|song) for offline', '', text.lower())
        for phrase in ACQUISITION_VOCABULARY:
            if phrase in lowered:
                problems.append(f'{rel} carries acquisition vocabulary: "{phrase}"')

    for page in [rel for rel in files if Path(rel).suffix in ('.html', '.htm')]:
        for target in references(read(root / page)):
            if target.startswith('..') or target not in present:
                problems.append(f'{page} asks for {target}, which the tree does not contain')
    return problems


class PlayerBuild(unittest.TestCase):
    """Assert over the tree the window loads, and over the sources that produce it."""

    @classmethod
    def setUpClass(cls):
        if not DIST.is_dir():
            raise unittest.SkipTest(
                'player/ui/dist is not built; run `npm --prefix player/ui run build`')

    def test_the_window_loads_this_build(self):
        config = json.loads(read(CONFIG))
        self.assertEqual(config['build']['frontendDist'], '../ui/dist')
        self.assertIn('ui', config['build']['beforeBuildCommand'])
        self.assertTrue((DIST / 'index.html').is_file())
        self.assertTrue((UI / 'package.json').is_file(), 'the build is a package, not a copy')

    def test_every_reference_resolves_inside_the_build(self):
        files = set(tree_files(DIST))
        wanted = references(read(DIST / 'index.html'))
        self.assertTrue(wanted, 'the entry document asks for its scripts and stylesheets')
        for target in wanted:
            self.assertIn(target, files, f'index.html asks for {target}')

    def test_the_player_names_only_the_social_reads(self):
        found = set()
        for rel in tree_files(DIST):
            if Path(rel).suffix in TEXT_SUFFIXES:
                found |= api_needles(read(DIST / rel))
        self.assertEqual(sorted(found - social_routes()), [],
                         'the player names this server\'s private routes')
        # The allowance is not vacuous: the probe ships, so "nothing outside the list" is a
        # statement about a build that actually asks a server something.
        self.assertIn('/api/v1/capabilities', found, 'the social probe is in the build')

    def test_the_social_allowance_is_read_only(self):
        # The exception is two public reads. A member's route needs a session this player does
        # not hold, so naming one would be reaching for a credential that is not there.
        body = ''.join(read(DIST / rel) for rel in tree_files(DIST)
                       if Path(rel).suffix in TEXT_SUFFIXES)
        for route in MEMBER_ROUTES + repo_routes():
            self.assertNotIn(route, body, f'the build must not name {route}')

    def test_the_absence_is_not_vacuous(self):
        # The build has to contain the client for "it names no private route" to mean anything.
        body = ''.join(read(DIST / rel) for rel in tree_files(DIST)
                       if Path(rel).suffix in TEXT_SUFFIXES)
        self.assertIn('/rest/', body, 'the Subsonic client is in the build')
        for route in ('getAlbumList2', 'search3'):
            self.assertIn(route, body, f'{route} is part of the client this test covers')

    def test_no_offline_or_download_machinery_is_left(self):
        self.assertEqual(audit(DIST, social_routes()), [],
                         'the built player carries machinery it must not')
        for rel in GONE:
            self.assertFalse((PLAYER / rel).exists(), f'{rel} is part of the removed feature')
        self.assertFalse(SHELL.exists(), 'the old shell is retired, not merely unused')
        lib = read(RUST / 'lib.rs')
        self.assertNotIn('offline::', lib)
        self.assertNotIn('mod offline', lib)

    def test_the_sources_carry_no_machinery_either(self):
        # A stale build could hide a regression in the source; this is the half that cannot.
        for base in (UI / 'src', RUST, IOS):
            for path in sorted(base.rglob('*')):
                if not path.is_file() or path.suffix not in ('.ts', '.svelte', '.rs', '.json', '.swift'):
                    continue
                if 'node_modules' in path.parts or '__pycache__' in path.parts or 'test' in path.name:
                    continue
                text = read(path)
                for token in OFFLINE_MACHINERY:
                    self.assertNotIn(token, text, f'{path.relative_to(PLAYER)} carries {token}')
                lowered = re.sub(r'download (?:album|song) for offline', '', text.lower())
                for phrase in ACQUISITION_VOCABULARY:
                    self.assertNotIn(phrase, lowered,
                                     f'{path.relative_to(PLAYER)} carries acquisition vocabulary: "{phrase}"')
        for rel in ('src-tauri/src/offline.rs', 'shell/offline.js'):
            self.assertFalse((PLAYER / rel).exists(), rel)

    def test_carplay_swift_strings_are_store_safe(self):
        """The bridge and guarded scene reuse the phone's Kept / On this iPhone language.

        CarPlay copy is native strings, not the Svelte build, so the store-safe audit has to
        read the Swift sources directly. A planted token in a copy is the negative control.
        """
        swift = sorted(IOS.rglob('*.swift'))
        self.assertTrue(swift, 'the native bridge sources are present')
        for path in swift:
            self.assertEqual(swift_problems(path.read_text()), [],
                             f'{path.relative_to(PLAYER)} is not store-safe')
        bridge = read(IOS / 'NativeAudioBridge.swift')
        self.assertIn('attribution = "Kept"', bridge)
        self.assertIn('attribution = "On this iPhone"', bridge)
        scene = read(IOS / 'CarPlaySceneDelegate.swift')
        self.assertTrue(scene.startswith('#if CARPLAY_SCENE\n'),
                        'the CarPlay scene must not compile in the default Phase 1 build')
        with tempfile.TemporaryDirectory() as tmp:
            planted = Path(tmp) / 'Planted.swift'
            planted.write_text('let a = "offline_manifest"\nlet b = "download album"\n'
                               'let c = "downloadUrl"\n')
            problems = '\n'.join(swift_problems(planted.read_text()))
        for needle in ('offline_manifest', 'download album', 'downloadUrl'):
            self.assertIn(needle, problems)

    def test_a_kept_copy_is_ids_not_addresses(self):
        """The narrowed rule, asserted rather than described.

        Keeping a song is a fetch, so what makes it not acquisition is that the page cannot say
        where from: `keep_add` takes an account and a song record, and the origin comes from the
        bound account through `subsonic::stream_url`. A signature that grew a `url`, `origin`,
        `address` or `host` argument would let a payload point the fetcher at another server,
        which is the thing `OFFLINE_MACHINERY` and `/download` exist to prevent.
        """
        source = read(KEEP)
        self.assertIn('subsonic::stream_url(', source,
                      'the origin is resolved from the bound account, as the play path does')
        signatures = dict(re.findall(
            r'#\[tauri::command[^\]]*\]\s*pub (?:async )?fn (keep_[a-z_]+)\(([^)]*)\)',
            source, re.S))
        self.assertEqual(sorted(signatures), ['keep_add', 'keep_clear', 'keep_list',
                                              'keep_remove', 'keep_source',
                                              'keep_storage_choose', 'keep_storage_get'])
        for name, arguments in signatures.items():
            for banned in ('url:', 'origin:', 'address:', 'host:',
                           'path:', 'dir:', 'folder:', 'bookmark:', 'label:', 'file:'):
                self.assertNotIn(banned, arguments,
                                 f'{name} takes {banned}, so a page could point it anywhere')
        self.assertIn('song_id: String', signatures['keep_source'])
        self.assertIn('keep::keep_add', read(RUST / 'lib.rs'),
                      'the command is reachable, not merely written')
        for name in ('keep_storage_get', 'keep_storage_choose'):
            arguments = re.findall(r'(\w+)\s*:', signatures[name])
            self.assertTrue(set(arguments) <= {'app', '_app', 'storage'},
                            f'{name} accepts only Tauri handles, not a path: {arguments}')
            self.assertIn(f'keep::{name}', read(RUST / 'lib.rs'),
                          f'{name} is registered with the window')
        # The page learns where kept songs live as words, never as a filesystem location.
        descriptor = re.search(
            r'pub struct StorageDescriptor\s*\{([^}]*)\}', source, re.S)
        self.assertIsNotNone(descriptor, 'StorageDescriptor is the shape the page receives')
        fields = re.findall(r'pub (\w+):', descriptor.group(1))
        self.assertEqual(fields,
                         ['mode', 'label', 'connected', 'can_choose', 'reason'])
        self.assertIn('rename_all = "camelCase"',
                      source[max(0, descriptor.start() - 160):descriptor.start()])
        self.assertIn('MANIFEST_FILE: &str = ".hardlylistening-kept.json"', source)
        folders = read(RUST / 'folders.rs')
        self.assertIn('BOOKMARK_FILE: &str = "kept-folder.bookmark"', folders)
        self.assertIn('path: data.join(BOOKMARK_FILE)', folders,
                      'the bookmark lives in the app data folder, not the music folder')

    def test_the_local_library_is_ids_not_locations(self):
        """The standalone library keeps paths, bookmarks and credentials in Rust.

        The page can only name a track id, a source id or — for upload — an account id. A
        signature that grew a path, URL, host, origin, bookmark or secret argument would let a
        payload point the catalogue at a location it was never given.
        """
        source = read(LOCAL_LIBRARY)
        signatures = dict(re.findall(
            r'#\[tauri::command[^\]]*\]\s*pub (?:async )?fn (local_[a-z_]+)\(([^)]*)\)',
            source, re.S))
        self.assertEqual(sorted(signatures), sorted(EXPECTED_LOCAL_COMMANDS))
        registration = read(RUST / 'lib.rs')
        for name, arguments in signatures.items():
            params = argument_names(arguments)
            self.assertEqual(set(params), EXPECTED_LOCAL_COMMANDS[name],
                             f'{name} accepts {params}, not the pinned ids/handles')
            for param in params:
                for banned in BANNED_LOCAL_PARAMETERS:
                    self.assertNotIn(banned, param,
                                     f'{name} takes {param}: a page could point it at a location')
            self.assertIn(f'local_library::{name}', registration,
                          f'{name} is registered with the window')
        # One command returns a loopback capability URL, never a filesystem path or remote route.
        self.assertIn('crate::keep::local_url(', source)
        self.assertIn('local/{track_id}', source)
        # Upload resolves the account binding and calls the one Rust-side import route; no URL
        # parameter reaches it.
        self.assertIn('crate::local_upload::upload_bytes(&bound, &secret, &name, &bytes)', source)
        upload = production_source(read(LOCAL_UPLOAD))
        self.assertIn(
            'request_url(bound, secret, &address::salt(), "uploadHardlyImport", &[])', upload)
        # The page-facing shapes carry display metadata, never the catalog's private columns.
        for shape in ('LocalTrack', 'LocalSourceInfo'):
            block = re.search(rf'pub struct {shape}\s*\{{([^}}]*)\}}', source, re.S)
            self.assertIsNotNone(block, f'{shape} is what the page receives')
            fields = re.findall(r'pub (\w+):', block.group(1))
            for private in ('path', 'bookmark', 'identity', 'identity_key',
                            'relative_path', 'content_key', 'cover_hash'):
                self.assertNotIn(private, fields, f'{shape} exposes {private}')

    def test_the_player_speaks_only_allowed_rest_endpoints(self):
        ui = ui_rest_endpoints()
        rust = rust_rest_endpoints()
        self.assertEqual(sorted(ui | rust), list(EXPECTED_REST_ENDPOINTS))
        self.assertEqual(rust - ui, {'uploadHardlyImport'},
                         'the one Rust-only route is the upload the page cannot name')
        self.assertNotIn('uploadHardlyImport', ui)
        for name in ('getAlbumList2', 'search3', 'ping', 'stream', 'getCoverArt'):
            self.assertIn(name, ui, f'{name} is part of the client this test covers')
        # Any explicit `/rest/<name>` path in production sources must be in the allowlist, and
        # the page's own tree must never name the Rust-side upload route.
        for base in (UI / 'src', RUST):
            for path in sorted(base.rglob('*')):
                if not path.is_file():
                    continue
                if path.suffix not in ('.ts', '.svelte', '.rs'):
                    continue
                if 'node_modules' in path.parts or 'test' in path.name:
                    continue
                text = read(path)
                if path.suffix == '.rs':
                    text = production_source(text)
                for match in REST_PATH.finditer(text):
                    self.assertIn(match.group(1), ui | rust,
                                  f'{path.relative_to(PLAYER)} names /rest/{match.group(1)}')
                if base == UI / 'src':
                    self.assertNotIn('uploadHardlyImport', text,
                                     f'{path.relative_to(PLAYER)} names the Rust-only upload route')
        body = ''.join(read(DIST / rel) for rel in tree_files(DIST)
                       if Path(rel).suffix in TEXT_SUFFIXES)
        for match in REST_PATH.finditer(body):
            self.assertIn(match.group(1), ui,
                          f'the build names /rest/{match.group(1)}')
        self.assertNotIn('uploadHardlyImport', body,
                         'the build must not name the Rust-only upload route')
        self.assertIn('/rest/', body, 'the Subsonic transport is in the build')
        for path in sorted(RUST.rglob('*.rs')):
            if path != LOCAL_UPLOAD:
                self.assertNotIn('"uploadHardlyImport"', production_source(read(path)),
                                 f'{path.relative_to(PLAYER)} is not the upload module')

    def test_the_audit_reports_planted_problems(self):
        # The negative control. If this ever passes silently, the assertions above prove nothing.
        with tempfile.TemporaryDirectory() as tmp:
            doctored = Path(tmp) / 'dist'
            shutil.copytree(DIST, doctored)
            page = doctored / 'index.html'
            page.write_text(page.read_text().replace(
                '</head>',
                '<script>const a = "/api/track/7/download"; const b = "offline_manifest";'
                ' const c = "download album"; const d = "/api/v1/social/comments";'
                ' const e = "uploadHardlyImport"; const f = "/rest/notAnEndpoint.view";</script>'
                '\n</head>', 1))
            # Audited with the real whitelist, so this also proves the whitelist is exact:
            # a social route *outside* it is still a problem, an allowed one is not.
            problems = '\n'.join(audit(doctored, social_routes()))
        self.assertIn('/api/track/7/download', problems)
        self.assertIn('offline_manifest', problems)
        self.assertIn('download album', problems)
        self.assertIn('/api/v1/social/comments', problems)
        self.assertIn('uploadHardlyImport', problems)
        self.assertIn(
            'names a /rest/ endpoint outside the player allowlist: notAnEndpoint', problems)
        self.assertNotIn('/api/v1/capabilities', problems)

    def test_the_acquisition_lists_are_not_empty(self):
        # Both lists are derived from live sources; an empty one would make the audit vacuous.
        self.assertIn('/api/tracks', acquisition_needles(),
                      'the endpoint list is read from web/js/repo-discovery.js')
        self.assertEqual(repo_routes(), ('/api/v1/repo/artist', '/api/v1/repo/releases',
                                         '/api/v1/repo/snapshot', '/api/v1/repo/subscriptions',
                                         '/api/v1/repo/tracks'))
        # The public whitelist is two social reads plus the anonymous cover capability,
        # and no member write, from the server's own sources.
        self.assertEqual(social_routes(), {'/api/v1/capabilities',
                                           '/api/v1/social/activity',
                                           '/api/art/'})


if __name__ == '__main__':
    unittest.main()
