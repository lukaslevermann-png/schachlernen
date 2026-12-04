# Schachlernen

Web-App (PWA), die deine öffentlichen Chess.com-Partien analysiert, deine größten Schwachstellen zeigt und daraus Training erstellt. Alles läuft im Browser: kein Server, kein Login, keine Datenbank. Deine Daten bleiben auf deinem Gerät.

## Funktionen

- **Übersicht**: deine größte Baustelle als Schlagzeile, Kennzahlen, Top-3-Schwachstellen, Rating-Kurve.
- **Schwächen**: nach Dringlichkeit sortiert, mit Belegen aus deinen Partien und konkreten Tipps:
  - Zeitmanagement (Zeitverluste, Zeitnot am Partieende, Zeitverbrauch in der Eröffnung)
  - schwache Eröffnungen je Farbe, mit Link zur Theorie
  - frühe Niederlagen (Taktik / Figurensicherheit), Endspiele
  - Tilt (Ergebnis direkt nach einer Niederlage), Farbe, Gegnerstärke gegenüber dem Elo-Erwartungswert, Tageszeit
  - Eröffnungsrepertoire-Tabelle, Verlustarten, Partiephasen
- **Training**:
  - *Fehler-Scan*: Stockfish (läuft im Browser) prüft deine letzten Niederlagen und findet die Züge, mit denen die Partie gekippt ist. Typen: Figur eingestellt, Matt übersehen, Vorteil verspielt, Taktik übersehen. Dazu der Anteil der Fehler in Zeitnot.
  - *Aufgaben aus deinen eigenen Fehlern*: Finde den besseren Zug. Gleichwertige Alternativen erkennt Stockfish ebenfalls an. Nicht gelöste Aufgaben kommen zuerst wieder.
  - *Tagesaufgabe* von Chess.com
  - *Wochenplan* aus deinen Top-Schwachstellen, zum Abhaken
- **Fortschritt**: Rating-Verlauf, Monatsbilanz, deine Chess.com-Bestwerte.

## Dateien

`index.html`, `app.css`, `app.js` (Logik), `sw.js` (Offline-Cache), `manifest.webmanifest` und die Icons. Bibliotheken kommen von cdnjs: chess.js 0.10.3 und stockfish.js 10.0.2.

## Hosting

Jeder statische Hoster mit HTTPS funktioniert, zum Beispiel GitHub Pages, Netlify oder Cloudflare Pages. Lade einfach den ganzen Ordner hoch, ein Build-Schritt ist nicht nötig.

## Als App installieren

- **iPhone / iPad**: Seite in Safari öffnen → Teilen → „Zum Home-Bildschirm“.
- **Mac**: Seite in Safari öffnen → Menü Ablage → „Zum Dock hinzufügen“.
