-- 2.2: Darstellung (Auto/Hell/Dunkel) gehört zum Konto und gilt auf jedem Gerät
ALTER TABLE users ADD COLUMN darstellung TEXT NOT NULL DEFAULT 'auto' CHECK (darstellung IN ('auto', 'hell', 'dunkel'));
