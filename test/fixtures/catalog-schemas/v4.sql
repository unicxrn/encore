-- The catalog schema as openCatalog() created it at user_version 4.
-- Dumped from sqlite_master of a database made by revision 019e45e itself, in creation order,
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
			tempoMapHash TEXT
		);

CREATE VIRTUAL TABLE charts_fts USING fts5(
			name, artist, album, charter, content='charts', content_rowid='id'
		);

CREATE TRIGGER charts_ai AFTER INSERT ON charts BEGIN
			INSERT INTO charts_fts(rowid, name, artist, album, charter)
			VALUES (new.id, new.name, new.artist, new.album, new.charter);
		END;

CREATE TRIGGER charts_ad AFTER DELETE ON charts BEGIN
			INSERT INTO charts_fts(charts_fts, rowid, name, artist, album, charter)
			VALUES ('delete', old.id, old.name, old.artist, old.album, old.charter);
		END;

CREATE TRIGGER charts_au AFTER UPDATE ON charts BEGIN
			INSERT INTO charts_fts(charts_fts, rowid, name, artist, album, charter)
			VALUES ('delete', old.id, old.name, old.artist, old.album, old.charter);
			INSERT INTO charts_fts(rowid, name, artist, album, charter)
			VALUES (new.id, new.name, new.artist, new.album, new.charter);
		END;
