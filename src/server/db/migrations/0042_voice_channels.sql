-- Sprachkanal-Link (Discord, TeamSpeak, Mumble): Vorgabe am Event, je Runde überschreibbar.
-- game_events.voice_url = eigener Link der Runde (null = Vorgabe des Events gilt).
ALTER TABLE main_events ADD COLUMN voice_url TEXT;
ALTER TABLE game_events ADD COLUMN voice_url TEXT;
