-- The catalog schema as openCatalog() created it at user_version 12.
-- Dumped from sqlite_master of a database made by revision 010e52c itself, in creation order,
-- without the shadow tables FTS5 makes on its own. Not edited by hand: see test/helpers/schema-catalog.ts.

CREATE TABLE charts (
			id INTEGER PRIMARY KEY,
			path TEXT UNIQUE NOT NULL,
			chartType TEXT NOT NULL,
			name TEXT, artist TEXT, album TEXT, genre TEXT, year INTEGER, charter TEXT,
			diffGuitar INTEGER, diffBass INTEGER, diffDrums INTEGER, diffKeys INTEGER, diffVocals INTEGER,
			songLength INTEGER,
			hasVideo INTEGER NOT NULL DEFAULT 0,
			hasBackground INTEGER NOT NULL DEFAULT 0,
			hasAlbumArt INTEGER NOT NULL DEFAULT 0,
			hasLyrics INTEGER NOT NULL DEFAULT 0,
			folderHash TEXT NOT NULL,
			modifiedTime INTEGER NOT NULL,
			scanVersion INTEGER NOT NULL DEFAULT 0,
			albumArtMd5 TEXT,
			instruments TEXT NOT NULL DEFAULT '[]',
			noteCounts TEXT NOT NULL DEFAULT '[]',
			maxNps TEXT NOT NULL DEFAULT '[]',
			diffBand INTEGER, diffRhythm INTEGER, diffGuitarCoop INTEGER, diffDrumsReal INTEGER,
			diffGuitarGhl INTEGER, diffBassGhl INTEGER, diffRhythmGhl INTEGER, diffGuitarCoopGhl INTEGER,
			previewStartTime INTEGER, icon TEXT, loadingPhrase TEXT,
			albumTrack INTEGER, playlistTrack INTEGER, drumType TEXT,
			modchart INTEGER NOT NULL DEFAULT 0,
			proDrums INTEGER NOT NULL DEFAULT 0,
			fiveLaneDrums INTEGER NOT NULL DEFAULT 0,
			has2xKick INTEGER NOT NULL DEFAULT 0,
			hasSoloSections INTEGER NOT NULL DEFAULT 0,
			hasVocals INTEGER NOT NULL DEFAULT 0,
			hasOpenNotes INTEGER NOT NULL DEFAULT 0,
			hasTapNotes INTEGER NOT NULL DEFAULT 0,
			hasForcedNotes INTEGER NOT NULL DEFAULT 0,
			hasFlexLanes INTEGER NOT NULL DEFAULT 0,
			chartHash TEXT,
			tempoMapHash TEXT,
			cloneHeroChecksum TEXT,
			nameStripped TEXT,
			artistStripped TEXT,
			albumStripped TEXT,
			charterStripped TEXT,
			genreStripped TEXT,
			addedAt INTEGER,
			sizeBytes INTEGER,
			videoBytes INTEGER
		);
CREATE TABLE plays (
			id INTEGER PRIMARY KEY,
			checksum TEXT NOT NULL,
			playedAt TEXT NOT NULL,
			songName TEXT, artistName TEXT, charterName TEXT,
			gameVersion TEXT, gameMode TEXT,
			playbackSpeed INTEGER,
			bandScore INTEGER, bandStars INTEGER, playerCount INTEGER,
			instrument TEXT, difficulty TEXT, profileName TEXT,
			score INTEGER, notesHit INTEGER, totalNotes INTEGER, maxStreak INTEGER,
			isFc INTEGER NOT NULL DEFAULT 0,
			isPfc INTEGER NOT NULL DEFAULT 0,
			stars INTEGER,
			avgMultiplier REAL,
			UNIQUE(checksum, playedAt)
		);
CREATE INDEX plays_checksum ON plays(checksum);
CREATE TABLE score_charts (
			checksum TEXT PRIMARY KEY,
			playCount INTEGER NOT NULL,
			rowCount INTEGER NOT NULL,
			hasOnlyConfirmedVariants INTEGER NOT NULL
		);
CREATE TABLE score_bests (
			checksum TEXT NOT NULL,
			variant INTEGER NOT NULL,
			difficulty INTEGER NOT NULL,
			percent INTEGER NOT NULL,
			isFullCombo INTEGER NOT NULL DEFAULT 0,
			playbackSpeed INTEGER NOT NULL,
			stars INTEGER NOT NULL,
			score INTEGER NOT NULL,
			scoreWithoutCleanPlayBonus INTEGER NOT NULL,
			PRIMARY KEY (checksum, variant)
		);
CREATE TABLE favourites (
			name TEXT NOT NULL COLLATE NOCASE,
			artist TEXT NOT NULL COLLATE NOCASE,
			charter TEXT NOT NULL COLLATE NOCASE,
			addedAt TEXT NOT NULL,
			PRIMARY KEY (name, artist, charter)
		);
CREATE TABLE setlists (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE COLLATE NOCASE,
			createdAt TEXT NOT NULL
		);
CREATE TABLE setlist_entries (
			setlistId TEXT NOT NULL,
			name TEXT NOT NULL COLLATE NOCASE,
			artist TEXT NOT NULL COLLATE NOCASE,
			charter TEXT NOT NULL COLLATE NOCASE,
			position INTEGER NOT NULL,
			addedAt TEXT NOT NULL,
			PRIMARY KEY (setlistId, name, artist, charter)
		);
CREATE INDEX setlist_entries_list ON setlist_entries(setlistId, position);
CREATE TABLE chart_added (
			name TEXT NOT NULL COLLATE NOCASE,
			artist TEXT NOT NULL COLLATE NOCASE,
			charter TEXT NOT NULL COLLATE NOCASE,
			addedAt INTEGER NOT NULL,
			PRIMARY KEY (name, artist, charter)
		) WITHOUT ROWID;
CREATE TABLE chart_health (
			id INTEGER PRIMARY KEY,
			path TEXT NOT NULL UNIQUE,
			stamp TEXT,
			checkVersion INTEGER NOT NULL,
			checkedAt INTEGER NOT NULL,
			blocking INTEGER NOT NULL DEFAULT 0,
			quality INTEGER NOT NULL DEFAULT 0,
			portability INTEGER NOT NULL DEFAULT 0,
			fixable INTEGER NOT NULL DEFAULT 0
		);
CREATE TABLE chart_findings (
			chart INTEGER PRIMARY KEY,
			findings BLOB NOT NULL
		);
CREATE TABLE chart_issue_codes (
			severity INTEGER NOT NULL,
			code TEXT NOT NULL,
			chart INTEGER NOT NULL,
			grp TEXT NOT NULL,
			findings INTEGER NOT NULL,
			fixable INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (severity, code, chart)
		) WITHOUT ROWID;
CREATE INDEX chart_issue_codes_chart ON chart_issue_codes(chart);
CREATE TABLE chart_updates (
			path TEXT PRIMARY KEY,
			chartHash TEXT NOT NULL,
			verdict TEXT NOT NULL,
			checkedAt INTEGER NOT NULL,
			alternates TEXT NOT NULL DEFAULT '[]'
		) WITHOUT ROWID;
CREATE TABLE catalog_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		) WITHOUT ROWID;
CREATE TRIGGER charts_reports_ad AFTER DELETE ON charts BEGIN
			DELETE FROM chart_issue_codes
				WHERE chart IN (SELECT id FROM chart_health WHERE path = old.path);
			DELETE FROM chart_findings
				WHERE chart IN (SELECT id FROM chart_health WHERE path = old.path);
			DELETE FROM chart_health WHERE path = old.path;
			DELETE FROM chart_updates WHERE path = old.path;
		END;
CREATE VIEW charts_search AS
		SELECT id,
			COALESCE(nameStripped, name) AS name,
			COALESCE(artistStripped, artist) AS artist,
			COALESCE(albumStripped, album) AS album,
			COALESCE(charterStripped, charter) AS charter
		FROM charts;
CREATE VIRTUAL TABLE charts_fts USING fts5(
			name, artist, album, charter, content='charts_search', content_rowid='id'
		);
CREATE TRIGGER charts_ai AFTER INSERT ON charts BEGIN
			INSERT INTO charts_fts(rowid, name, artist, album, charter)
			VALUES (new.id, COALESCE(new.nameStripped, new.name), COALESCE(new.artistStripped, new.artist),
				COALESCE(new.albumStripped, new.album), COALESCE(new.charterStripped, new.charter));
		END;
CREATE TRIGGER charts_ad AFTER DELETE ON charts BEGIN
			INSERT INTO charts_fts(charts_fts, rowid, name, artist, album, charter)
			VALUES ('delete', old.id, COALESCE(old.nameStripped, old.name), COALESCE(old.artistStripped, old.artist),
				COALESCE(old.albumStripped, old.album), COALESCE(old.charterStripped, old.charter));
		END;
CREATE TRIGGER charts_au AFTER UPDATE ON charts BEGIN
			INSERT INTO charts_fts(charts_fts, rowid, name, artist, album, charter)
			VALUES ('delete', old.id, COALESCE(old.nameStripped, old.name), COALESCE(old.artistStripped, old.artist),
				COALESCE(old.albumStripped, old.album), COALESCE(old.charterStripped, old.charter));
			INSERT INTO charts_fts(rowid, name, artist, album, charter)
			VALUES (new.id, COALESCE(new.nameStripped, new.name), COALESCE(new.artistStripped, new.artist),
				COALESCE(new.albumStripped, new.album), COALESCE(new.charterStripped, new.charter));
		END;
CREATE INDEX charts_checksum ON charts(cloneHeroChecksum);
CREATE INDEX charts_meta ON charts(
			COALESCE(COALESCE(nameStripped, name), '') COLLATE NOCASE,
			COALESCE(COALESCE(artistStripped, artist), '') COLLATE NOCASE,
			COALESCE(COALESCE(charterStripped, charter), '') COLLATE NOCASE
		);
CREATE INDEX charts_added ON charts(addedAt);
