# UniBoard 2.0

Ein eigenstaendiges Whiteboard fuer ein Uni-Projekt, lokal oder als Render-Demo.
Miro-aehnliche Bedienlogik, aber eigene Oberflaeche und eigener Code. Keine
Miro-Verbindung, keine Cloud-Anmeldung, keine externen Schriftarten, keine
Telemetrie, keine automatischen Updates.

## Direkt starten (Windows x64)

Dieser Projektordner enthaelt eine portable, pruefsummenverifizierte
Node.js-Laufzeit **24.11.1** unter `.runtime\node-v24.11.1-win-x64`.
Es wird nichts systemweit installiert. Der fertige Build liegt unter `dist`.

1. `Start.cmd` doppelklicken oder in PowerShell `.\Start.ps1` ausfuehren.
2. `http://127.0.0.1:4310` im Browser oeffnen.
3. Den einmaligen Einrichtungsschluessel aus der Serverkonsole in die
   Einrichtungsmaske kopieren und das erste Administratorkonto anlegen.
   Die Adresse funktioniert nur, solange der Server laeuft. Bei manuellem
   Start das Konsolenfenster offen lassen; Schliessen beendet den Server.
4. Unter **Konto anlegen** persoenliche Konten fuer die Gruppe erstellen.
   Benutzernamen: 3-40 Zeichen (`a-z`, `0-9`, `.`, `_`, `-`);
   Passwoerter: 12-200 Zeichen.
5. Ein Board erstellen und gemeinsam bearbeiten.

Wird die Einrichtung nicht abgeschlossen, erzeugt ein Serverneustart einen
neuen Schluessel. Nach der Einrichtung ist dieser Weg gesperrt. Es gibt keine
oeffentliche Selbstregistrierung. Zugangsdaten nicht fuer andere Dienste
wiederverwenden. Bei einer PowerShell-Sperre die Hochschul-IT nach der
zulaessigen Ausfuehrung lokaler Skripte fragen; Richtlinien nicht umgehen.

## Im lokalen Netz zusammenarbeiten

```powershell
.\Start.ps1 -Lan
```

Auf anderen Rechnern `http://<LAN-IP-des-Servers>:4310` aufrufen. Die passende
IPv4-Adresse findet ihr mit `Get-NetIPConfiguration`. `0.0.0.0` ist eine
Bindeadresse, keine Browseradresse. Server muss waehrend der Zusammenarbeit
laufen. Beim normalen Start wird nur `127.0.0.1` gebunden.

**HTTP verschluesselt weder Passwoerter noch Boardinhalte.** Unverschluesselten
LAN-Modus nur fuer Demonstrationen in einem isolierten, vertrauenswuerdigen
Netz mit Testpasswoertern verwenden. Fuer regulaere LAN-Nutzung ein von den
Clients vertrautes Zertifikat der Hochschul-/lokalen CA und einen dazu
passenden Hostnamen verwenden:

```powershell
.\Start.ps1 -Lan -TlsKey 'C:\Zertifikate\uniboard.key' -TlsCert 'C:\Zertifikate\uniboard.pem'
```

Dann `https://<Hostname-im-Zertifikat>:4310` aufrufen. Es gibt keine externen
Zertifikatsdienste in der Anwendung; Beschaffung und Vertrauensstellung sind
Aufgaben der lokalen IT. Keine Zertifikatswarnungen ignorieren. Eine Firewall-
Freigabe auf das private/benoetigte Subnetz und den gewaehlten TCP-Port
beschraenken. Keine Router-Portfreigabe oder direkte Internetfreigabe dieses
lokalen Starts. Fuer die gehostete Demo siehe den Render-Abschnitt.

Ein anderer Port ist mit `-Port 4320` moeglich. Genau **einen Serverprozess pro
Datenverzeichnis** starten. Das Datenverzeichnis muss lokal auf dem Server
liegen, nicht auf einem Netzlaufwerk oder in einem aktiv synchronisierten
OneDrive-Ordner. Der Windows-Starter speichert neue Datenbanken deshalb
standardmaessig unter `%LOCALAPPDATA%\UniBoard\data`. Eine bereits vorhandene
Projekt-Datenbank unter `data\uniboard.sqlite` wird weiterhin verwendet,
damit bestehende Daten nicht verschwinden. Solche Datenbanken vor dauerhaftem
Betrieb ausserhalb von OneDrive ablegen. Ein explizites `DATA_DIR` hat Vorrang:

```powershell
$env:DATA_DIR = 'C:\UniBoard-Daten'
.\Start.ps1 -Lan
```

Alle angemeldeten Konten koennen **alle** Boards lesen und bearbeiten.
Es gibt keine privaten Boards oder fein abgestuften Boardrechte.
Nur Administratoren koennen weitere Konten erstellen. Sitzungen laufen nach
12 Stunden ab. Passwoerter sind mit zufaelligem Salt und scrypt gehasht;
Sitzungstoken werden serverseitig nur gehasht gespeichert, Cookies sind
HttpOnly und SameSite=Strict (bei HTTPS auch Secure). Es gibt Ratenlimits fuer
Anmeldung und Kontoanlage, aber keine produktionsreife Benutzerverwaltung,
Passwortwiederherstellung oder Kontoloeschung in dieser Basisversion.

## Kostenlose Website-Demo auf Render

**Nur fuer Tests mit unkritischen Inhalten, nicht fuer verlaessliche
Datenspeicherung oder produktiven Internetbetrieb.** Die kostenlose Instanz
hat keine persistente Disk. Konten, Sitzungen und Boards gehen bei
Neustarts, Deployments oder dem Ruhemodus verloren. Render versetzt kostenlose
Webdienste nach Inaktivitaet in den Ruhemodus; der naechste Aufruf kann dauern.
Wichtige Boards vorab als JSON exportieren und spaeter wieder importieren.
Siehe [Render Free](https://render.com/docs/free).

### 1. Anwendung zu GitHub hochladen

In das private Repository `muellerung/Digital-Whiteboard` gehoert der
**Inhalt dieses UniBoard-Ordners**, nicht nur ein Board-JSON:

- Ordner `src`, `public` und `tests`
- `package.json`, `package-lock.json`, `tsconfig.json`
- `render.yaml`, `.gitignore` und `README.md`
- Optional die Windows-Starter, den Ordner `scripts` und `Entwickeln.ps1`
  fuer lokale Nutzung

`package.json` und `render.yaml` muessen direkt im Repository-Hauptverzeichnis
liegen. Im GitHub-Upload die benoetigten Ordner und Dateien auswaehlen und
mit **Commit changes** speichern. Versteckte Dateien wie `.gitignore` bei
Bedarf separat ueber **Add file > Create new file** anlegen.

**Nicht hochladen:** `node_modules`, `dist`, `.runtime`, `data`, `backups`,
SQLite-Dateien, private Schluessel, Zugangsdaten oder persoenliche Exporte.
Beim Browser-Upload wird `.gitignore` nicht als Schutz angewendet.
Board-JSON erst nach dem Deployment in der Website importieren.
Nur Inhalte hochladen, fuer die eine Freigabe zur externen Speicherung besteht.

### 2. Render verbinden und starten

1. Im Render-Dashboard **New > Blueprint** waehlen.
2. GitHub verbinden und Render Zugriff auf **nur dieses private Repository**
   geben. Danach `Digital-Whiteboard` auswaehlen.
3. Die Konfiguration aus `render.yaml` pruefen: ein **Free Web Service**,
   keine kostenpflichtige Disk oder Datenbank. Dann bereitstellen.
4. Falls stattdessen manuell **New > Web Service** verwendet wird:
   Runtime **Node**, Root Directory leer, Build Command
   `npm ci --include=dev --ignore-scripts --no-audit --no-fund && npm run build`,
   Start Command `npm start`, Instance Type **Free**, Health Check
   `/api/status`. Umgebungsvariablen `NODE_VERSION=24.11.1`,
   `HOST=0.0.0.0`, `DATA_DIR=/tmp/uniboard-data` setzen.
   `PORT` vergibt Render selbst.
5. Nach erfolgreichem Deployment die angebotene `https://...onrender.com`-URL
   oeffnen. Den **Einrichtungsschluessel** aus den Render-Logs in die Website
   kopieren, das erste Administratorkonto anlegen und weitere Konten erstellen.
   Den Schluessel nicht teilen oder ins Repository schreiben.
6. In der Website ueber **Import** den vorhandenen UniBoard-JSON-Export
   auswaehlen. Er wird als neues Board angelegt.

Das private GitHub-Repository macht die Website **nicht privat**: Die
Anmeldeseite ist oeffentlich erreichbar. Boardinhalte erfordern eine Anmeldung;
alle angelegten Konten koennen alle Boards sehen und bearbeiten.
Das Anmeldelimit zaehlt nur fehlgeschlagene bzw. noch laufende Passwortpruefungen
pro normalisiertem Benutzernamen: maximal 20 in 15 Minuten. Erfolgreiche Logins
verbrauchen keinen Versuch; bestehende Fehlversuche bleiben erhalten.
Andere Konten werden nicht durch eine gemeinsame Proxy-/Hochschul-IP gesperrt.
Forwarded-IP-Header werden nicht vertraut. Bei HTTP 429 die angezeigte Restwartezeit
abwarten; sie steht auch im `Retry-After`-Header. Die Einrichtung und Kontoanlage
haben separate Limits. Die Limits sind pro Serverprozess und nicht persistent.

### Feste Testkonten trotz kostenloser Render-Instanz

Optional lassen sich etwa 20 Testkonten bei jedem Start automatisch
wiederherstellen. **Absichtlich unsicher: Passwort = kleingeschriebener
Benutzername, auch bei den genau zwei Administratoren der Liste.**
Wer einen Namen kennt oder erraet, kann sich damit anmelden. Keine echten
Passwoerter wiederverwenden und keine vertraulichen Inhalte speichern.
Die Liste nur mit Namen erstellen, deren externe Speicherung erlaubt ist.

1. Zuerst die aktuelle Anwendung aus dem Upload-Ordner `Render` zu GitHub
   hochladen und das Deployment abwarten. Die alte Version unterstuetzt diese
   Konfiguration noch nicht.
2. Lokal im **UniBoard-Hauptordner**, nicht im Upload-Unterordner `Render`,
   `Testkonten-Erstellen.cmd` doppelklicken. Die mitgelieferte Node-Version
   und ein aktueller Build sind erforderlich; falls noetig vorher
   `.\Entwickeln.ps1` ausfuehren.
3. Die 20 Anmeldenamen als `vorname.nachname` eingeben, Umlaute als
   `ae/oe/ue`, Eszett als `ss`. Alle Namen werden kleingeschrieben.
   Anschliessend die Nummern der beiden Administratoren auswaehlen.
   Fuer eine andere Kontenzahl in PowerShell beispielsweise
   `.\Testkonten-Erstellen.ps1 -Anzahl 15` aufrufen.
   Die Erstellungshilfe verwendet `scripts/create-demo-accounts.mjs`;
   diesen Ordner zusammen mit dem Starter aufbewahren. Sie funktioniert
   auch mit Windows PowerShell 5.1, die der Doppelklick-Starter verwendet.
4. Die erzeugte JSON-Liste mit zufaelligen Salts und scrypt-Hashes wird
   **in die Zwischenablage kopiert**, nicht als Datei gespeichert.
   In Render den Web Service oeffnen, unter **Environment > Edit**
   diese beiden Variablen hinterlegen:

   | Key | Value |
   |---|---|
   | `DEMO_ACCOUNTS_JSON` | Den gesamten Inhalt der Zwischenablage einfuegen |
   | `ALLOW_INSECURE_DEMO_ACCOUNTS` | `true` |

5. **Save, rebuild, and deploy** waehlen. Danach die Website neu laden.
   Ein Einrichtungsschluessel ist nicht mehr erforderlich.
   Anmeldename und Passwort entsprechen jeweils exakt dem kleingeschriebenen
   Namen, beispielsweise beide `anna.beispiel`.

Die Liste bleibt als Render-Umgebungsvariable erhalten und legt verlorene
Konten automatisch neu an. **Boards werden dadurch nicht gesichert.**
Bei bereits vorhandenen Konten aus der Liste werden Passwort und Admin-Rolle
bei jedem Start auf den konfigurierten Stand gesetzt; die interne Konto-ID
bleibt erhalten. Bei Aenderungen werden ihre bisherigen Sitzungen abgemeldet.
Andere Konten, auch eventuell vorhandene weitere Administratoren, bleiben
unveraendert. Das Entfernen eines Namens aus der Liste loescht sein Konto
nicht aus einer noch vorhandenen Datenbank.

Ohne ausdrueckliche Freigabe wird keine Hash-Liste akzeptiert. Eine ungueltige
Liste bricht den Start ab, bevor Konten geaendert werden. Die Ausnahme fuer
kurze Passwoerter gilt nur bei der Anmeldung der aufgelisteten Konten;
manuell neu angelegte Konten benoetigen weiterhin 12-200 Zeichen.
Die Anmeldeseite und die Serverlogs kennzeichnen den unsicheren Testbetrieb.
Hash-Liste und Namen nicht in GitHub, `render.yaml`, Chat oder Board ablegen;
die Hashes schuetzen hier nicht vor dem Erraten des bekannten Passwortschemas.

Zum Beenden des unsicheren Betriebs muessen auch die schwachen Konten in der
Datenbank ersetzt oder entfernt werden; nur das Entfernen der beiden
Umgebungsvariablen aendert deren gespeicherte Passwoerter nicht.

### HTTPS und Betrieb

Render terminiert HTTPS vor dem Node-Server. Der Server verwendet
`RENDER_EXTERNAL_URL` als festen erwarteten Browser-Ursprung und setzt
`Secure`-Sitzungscookies, obwohl die interne Verbindung HTTP ist.
Weitergeleitete Protokoll-/Host-Header werden dafuer nicht vertraut.
`PUBLIC_ORIGIN` kann fuer eine eigene Domain explizit gesetzt werden,
beispielsweise `https://board.example.org` (ohne abschliessenden Schraegstrich).
Der oeffentliche Zugriff muss ueber diesen HTTPS-Proxy erfolgen; keine direkte
Freigabe des internen HTTP-Ports. Lokal ohne diese Variablen bleibt der
HTTP-/TLS-Betrieb unveraendert. Genau eine Serverinstanz verwenden.

Fuer spaeteren dauerhaften Betrieb waeren ein kostenpflichtiger Dienst mit
persistenter Disk, ein `DATA_DIR` unter deren Mount-Pfad, regelmaessige
Datensicherungen sowie eine gesonderte Betriebs-/Sicherheitspruefung noetig.
Die Demo-Konfiguration legt nichts davon an.

## Funktionen und Bedienung

| Aktion | Bedienung |
|---|---|
| Auswahl | `V`, Objekt anklicken |
| Hintergrund | Die Boardflaeche bleibt genauso hell wie vor dem Erstellen eines Boards; Werkzeugwechsel veraendern ihre Farbe nicht |
| Mehrfachauswahl | Umschalt + Klick, Auswahlrechteck oder freihandige Polygonauswahl mit dem Lasso-Werkzeug |
| Ansicht verschieben | Rechte oder mittlere Maustaste gedrueckt halten und ziehen; alternativ Leertaste + ziehen (in jedem Werkzeug) |
| Touch-Navigation | Zwei Finger ziehen: Ansicht verschieben; Abstand aendern: am gemeinsamen Mittelpunkt zoomen. Kein Werkzeugwechsel erforderlich |
| Touch-Zeichnen | Ohne erkannten Stift zeichnet ein Finger im Stiftwerkzeug; nach erkannter Stifteingabe navigieren nur zwei Finger |
| Haftnotiz / Text | `N` / `T`, dann auf die Flaeche klicken |
| Rechteck / Ellipse / Pfeil | `S` / `O` / `L`, dann aufziehen |
| Freihand schreiben/zeichnen | `P`; Punktcursor, drei direkt anklickbare Staerken (2/4/8 px) und eigene Staerke per Schieberegler (1-40 px); bei 100 % entspricht ein Board-Pixel einem Bildschirm-Pixel |
| Linie zeichnen und halten | Im Stiftwerkzeug mit einem aktiven Stift eine annaehernd gerade Linie zeichnen; am Ende etwa 0,65 Sekunden aufgesetzt halten. Die Vorschau wird gerade, Abheben speichert. Weiterzeichnen stellt Freihand wieder her; Rueckgaengig entfernt die Linie |
| Radierer | Strichradierer (`E`) fuer ganze Striche oder Punktradierer fuer beruehrte Strichteile; beide mit drei Groessen (10/24/48 px Durchmesser) |
| Rahmen | `F`, Bereich aufziehen; Namen direkt per Doppelklick bearbeiten |
| Text bearbeiten | Notiz, Rechteck und Ellipse per Klick; Freitext/Rahmentitel per Doppelklick. Verlassen oder Strg+Enter speichert, Esc verwirft; neue aufgezogene Formen gehen direkt in die Texteingabe |
| Textformat | Kleine Zeile ueber dem Objekt: Arial, Schriftgroesse mit zwei Direktpfeilen, Fett, Kursiv und direkt anklickbare voreingestellte Farben. Markierter Text wird separat formatiert; ohne Markierung oder bei kompletter Markierung gilt das Format fuer das ganze Objekt |
| Notiz-/Formtext | Platzhalter XXX; automatische Anpassung an die Objektgroesse, feste Schriftgroesse oder Rueckkehr zu Auto. Ellipsentext ist horizontal und vertikal mittig in einem sicher innerhalb der Ellipse liegenden Textbereich |
| Objekt verschieben | Im Auswahlmodus ziehen |
| Groesse aendern | Einzelobjekt am Eckpunkt; mehrere ausgewaehlte/gruppierte Objekte gemeinsam proportional am aeusseren Eckpunkt skalieren |
| Farbe | In der kleinen Objektzeile; alternativ im Eigenschaftenfenster fuer andere Objekte |
| Loeschen | `Entf`, Ruecktaste oder Loeschwerkzeug |
| Zoom | Mausrad/Trackpad oder `+` / `-` unten links; Zoomleiste am Griff verschiebbar |
| Alle Inhalte anzeigen | Schaltflaeche unten links |
| Export | Aktuelles Board als versioniertes UniBoard-JSON herunterladen |
| Import | UniBoard-JSON als **neues** Board importieren |
| Rueckgaengig / Wiederholen | `Strg+Z` / `Strg+Umschalt+Z` oder `Strg+Y` |
| Kopieren / Einfuegen / Duplizieren | `Strg+C` / `Strg+V` / `Strg+D` (interne Objektzwischenablage dieses Tabs) |
| Gruppieren / Aufheben | `Strg+G` / `Strg+Umschalt+G`; Aufheben entfernt nur die aeussere Gruppe und erhaelt innere Gruppen (maximal 32 Ebenen) |
| Ausrichten / Verteilen | Links unter **Auswahl und Anordnung** |
| Raster | Dort **Am Raster einrasten** aktivieren; Rasterweite 24 Boardeinheiten |
| Bilder | **Bild einfuegen** oder Bild direkt mit Strg+V aus der Systemzwischenablage einfuegen |
| Kommentare | Kommentare von Notizen, Rechtecken und Ellipsen beim Ueberfahren sehen; ueber die Sprechblase einen Kommentar schreiben. Andere Objektkommentare weiterhin im Eigenschaftenfenster |
| Mauszeiger anderer Teilnehmer | Werden mit Benutzernamen live auf demselben Board angezeigt |
| PNG | **Als PNG exportieren**, ohne Auswahlrahmen oder Teilnehmerzeiger |
| Timer | Links **Workshop-Timer** oeffnen, Minuten festlegen, Start/Pause/Zuruecksetzen |
| Werkzeugleiste verschieben | Am gepunkteten Griff ziehen; fokussiert auch mit Pfeiltasten; Doppelklick auf den Griff setzt die Position zurueck |
| Werkzeugleiste drehen | **↔ / ↕** am Griff wechselt zwischen vertikal und horizontal |
| Schnellauswahl anpassen | **⚙** an der Werkzeugleiste: Haken fuer direkte Auswahl setzen; alles andere bleibt unter **⋯**, auch Rueckgaengig, Wiederholen und Loeschen |
| Seitenleisten aus-/einblenden | Icons oben: **Projekte** bzw. **Eigenschaften** (Beschriftung beim Ueberfahren) |
| Weitere Werkzeuge | **⋯** in der schmalen linken Zeichenleiste: Lasso, Ellipse, Punktradierer, Rahmen und Praesentationsrahmen; Tastenkuerzel funktionieren weiterhin |
| Hilfe und Abmelden | **⋯** oben rechts |
| Board-Suche | Links Text oder Objektart eingeben; Treffer anklicken, um ihn auszuwaehlen und anzuspringen |
| Vorlagen | Links **Haftnotiz-Vorlagen**: Ideensammlung, Retrospektive oder Kanban in der aktuellen Ansicht einfuegen |
| Sperren / Entsperren | Links **Auswahl und Anordnung**; gesperrte Objekte bleiben auswaehlbar und kommentierbar |
| Ebenen | Neue Objekte liegen ueber bestehenden. Bewegte Objekte werden nach vorne gesetzt; normale Rahmen nehmen nur vollstaendig enthaltene Objekte auf hoeheren Ebenen mit |
| Praesentieren | Separate **Praesentationsrahmen** (16:9) aufziehen, Foliennummer in der Objektzeile aendern; **Praesentieren** zeigt nur ihren Ausschnitt in Nummernreihenfolge |
| Vollbild | Optional im Praesentationsmodus. **Beenden** oder Esc stellt die vorherige Arbeitsansicht und Auswahl wieder her |

Tasten gelten ausserhalb von Eingabefeldern. Unter macOS wird auch Cmd statt
Strg unterstuetzt. Alle Befehle gibt es auch als Schaltflaechen.
Werkzeugleistenposition und ein-/ausgeblendete Seitenleisten gelten fuer den
aktuellen Tab bis zum Neuladen. Ausrichtung und Schnellauswahl werden in diesem
Browser gespeichert, nicht auf dem Server; sie gelten fuer alle Konten in diesem
Browserprofil. Ueber das Zahnrad lassen sie sich auf den Standard zuruecksetzen.
Das Handwerkzeug wurde durch direktes
Verschieben mit der rechten/mittleren Maustaste oder Leertaste ersetzt.
Notizen, Rechtecke und Ellipsen werden direkt auf dem Board bearbeitet.
**Eigenschaften** oeffnet alternativ auch fuer diese Objekte den rechten Editor
fuer Inhalt, Farbe und Kommentare. Ohne Auswahl zeigt das Fenster einen Hinweis.
Projektleiste und Eigenschaften sind anfangs auf allen Bildschirmen ausgeblendet.
**Projekte** oeffnet eine ueberlagerte Leiste mit Boards, Import/Export, Bildern
und aufklappbaren Zusatzfunktionen; die Boardflaeche bleibt immer volle Breite.
Die Kopfzeile ist am Desktop 36 Pixel hoch, bei Touch/kleinen Bildschirmen
44 Pixel. Die vertikale Icon-Werkzeugleiste ist 42 Pixel breit (54 bei Touch),
bei geringer Hoehe scrollbar und weiterhin verschiebbar. Horizontal scrollt nur
die Schnellauswahl; Griff, Ausrichtung, Zahnrad und **⋯** bleiben erreichbar.
Beim Oeffnen von Zusatzmenues oder Zeichenoptionen wird die Leiste automatisch
so ins Board geschoben, dass Leiste und Zusatzpanel nebeneinander (vertikal) oder
untereinander (horizontal) sichtbar bleiben. Grosse Zusatzpanels sind scrollbar.
Zusatzmenues schliessen
bei Auswahl, Klick ausserhalb oder Esc; Touchflaechen bleiben mindestens 44 Pixel.

### Touch, Stift und Handballenschutz

Zwei Finger zoomen und verschieben die Ansicht gleichzeitig in **jedem**
Werkzeug, auch bei ausgewaehltem Stift oder Radierer. Eine begonnene
Fingeraktion (Zeichnen, Objektverschieben, Radieren oder Notiz anlegen) wird
beim zweiten Finger verworfen, ohne sie auf dem Server zu speichern.
Nach Ende der Zweifingergeste zeichnet ein verbleibender Finger nicht
ploetzlich weiter: Zuerst alle Finger abheben, dann neu ansetzen.

Erkennt der Browser einen Stiftkontakt, hat dieser Vorrang vor Touch.
Touchkontakte, die bereits beim Stiftkontakt aufliegen oder waehrenddessen
beginnen, bleiben bis zu ihrem Abheben gesperrt. Neu aufgesetzte Finger
funktionieren **sofort nach Abheben des Stifts**, ohne Wartezeit.
Stift-Hover unterbricht keine Zweifingergeste. Es gibt keinen Ausschluss
anhand der Kontaktgroesse: Safari und andere Browser koennen auch fuer normale
Finger grosse Kontaktflaechen melden.
Nach erkanntem Stift werden einzelne Touchkontakte fuer den Rest dieses
Seitenaufrufs ignoriert, damit ein aufgelegter Handballen die Ansicht nicht
verschiebt. Nur zwei neu aufgesetzte Finger navigieren. Zum erneuten reinen
Fingerzeichnen die Seite neu laden.
Bei Fokusverlust, Appwechsel oder abgebrochenem Kontakt werden Vorschauen
verworfen und die Kontaktzustaende zurueckgesetzt.

**Dies ist browserseitige Kontaktunterdrueckung, keine garantierte
Hardware-Handballenerkennung.** Das Geraet und sein Treiber muessen einen
aktiven Stift als `pointerType=pen` melden. Passive kapazitive Stifte, die
wie Finger gemeldet werden, lassen sich nicht verlaesslich unterscheiden.
Die Kontaktgroesse wird nicht von jedem Geraet zuverlaessig gemeldet.
Aktuelle Browser mit Pointer Events verwenden. Apple Pencil/iPad Safari,
Android und Linux Mint/Wacom muessen am echten Geraet getestet werden;
eine bestimmte Schreiblatenz oder vollstaendige Handballenerkennung ist
damit noch nicht nachgewiesen.

### Frontalunterricht und Praesentation

Das Werkzeug **Praesentationsrahmen** erzeugt unabhaengige 16:9-Ausschnitte.
Sie bewegen niemals Inhalte mit und koennen nicht gruppiert oder mit Pfeilen
verbunden werden. Groessenaenderung erhaelt das Seitenverhaeltnis.
Die Foliennummer in der Objektzeile bestimmt die Praesentationsreihenfolge
(bei gleichen Nummern stabil nach Objekt-ID). **Praesentieren** zeigt nur den
jeweiligen Ausschnitt und blendet alle Bearbeitungsleisten,
Raster, Auswahl und fremde Mauszeiger aus. Bearbeitung und Bearbeitungs-
Tastenkuerzel sind dann gesperrt. Pfeiltasten, Bild auf/ab oder die sichtbaren
Navigationsschaltflaechen wechseln zwischen den Rahmen; Touch-Gesten,
Mausrad und Ziehen bewegen weiterhin nur die Ansicht. Noch ungespeicherte
Text-/Kommentarentwuerfe muessen vorher gespeichert oder verworfen werden.
Ohne Praesentationsrahmen wird das gesamte Board angezeigt. Normale Rahmen
sind nicht automatisch Praesentationsfolien.

**Vollbild** nutzt die Browser-Vollbildfunktion nur auf ausdruecklichen Klick.
Wenn diese auf dem Geraet nicht verfuegbar ist, bleibt der ablenkungsfreie
Praesentationsmodus im Browserfenster benutzbar. Esc kann vom Browser zuerst
zum Verlassen des nativen Vollbilds verwendet werden; **Beenden** ist immer
sichtbar. Beim Beenden werden Zoom, Position, Auswahl und Werkzeug der
Arbeitsansicht wiederhergestellt. Das Board bleibt live mit dem Server
verbunden; dies ist keine unveraenderliche Praesentationskopie.

Nach Abstimmung umfasst dieser Ausbauschritt Touch/Gesten, Handballenschutz
und Praesentation. PDF-/PPTX-Import, MP4-Wiedergabe, ein separates Markerwerkzeug,
ein lokaler Offline-Arbeitsbereich und KI-Strukturierung sind **noch nicht**
implementiert. Der Render-Free-Datenverlust und die bisherige Abhaengigkeit
von einer Serververbindung bleiben unveraendert. Diese Version erfuellt
deshalb noch nicht den gesamten Use Case Unterrichtsvorbereitung.

Sperren schuetzt vor versehentlicher Bearbeitung und wird serverseitig fuer
direkte Objektaktionen geprueft: Eine Aktion mit gesperrten Objekten wird
vollstaendig abgelehnt. Jede angemeldete Person darf explizit entsperren;
dies ist kein Berechtigungssystem. Gruppen werden gemeinsam gesperrt.
Rahmen-/Gruppenbewegungen mit gesperrten Mitgliedern muessen zuerst
entsperrt werden. Angedockte Pfeile folgen ihren Zielen auch gesperrt.
Kopien gesperrter Objekte sind entsperrt. Vorlagen, Ebenen und Sperren sind
Teil des Objektverlaufs und werden live synchronisiert.

### Zeichnen, Rahmen und Verbindungen

Freihand basiert auf Pointer Events und funktioniert mit Maus und
browserseitig unterstuetztem Stift. Kurven werden als skalierbare Punktfolgen
gespeichert, nicht als Screenshots. Einzelne Punkte sind ebenfalls moeglich.
Farbe und Strichstaerke werden fuer neue Striche eingestellt. Der Strichradierer
entfernt ganze Striche; der Punktradierer schneidet nur beruehrte Strichteile
aus und erhaelt die uebrigen Teile als skalierbare Striche. Eine Radiergeste ist ein
gemeinsamer, rueckgaengig machbarer Schritt. Druckempfindlichkeit und
Handschrifterkennung sind nicht enthalten. Grenzen des browserseitigen
Handballenschutzes siehe oben.

**Linienerkennung** arbeitet lokal ohne KI und ohne externe Dienste. Sie gilt
nur fuer aktive Stifte, die der Browser als `pointerType=pen` meldet, nicht
fuer Maus oder Finger. Mindestens 24 Bildschirm-Pixel lange, annaehernd
geradlinige Striche werden nach 650 ms Halten geglaettet. Kleine Bewegungen
innerhalb von 4 Bildschirm-Pixeln am Endpunkt unterbrechen das Halten nicht.
Kurven, Ecken, Schleifen und deutliches Zurueckzeichnen bleiben Freihand.
Die Richtung zwischen Anfang und Ende bleibt erhalten: kein Einrasten am
Raster oder an Winkeln. Farb-/Staerkenwahl, Notiz-/Formzuordnung, Speicherung,
Radieren und Rueckgaengig nutzen weiterhin den normalen Freihandstrich.
Weiterbewegen, Abheben, Abbruch, Werkzeug- oder Boardwechsel beendet die
Halteerkennung. Rechtecke und Kreise werden noch nicht automatisch erkannt.

Neue Objekte erhalten eine hoehere Ebene als bestehende, auch Vorlagenrahmen.
Ein Rahmen ueber bestehender Handschrift nimmt diese nicht mit. Wird dagegen
die Handschrift auf den Rahmen geschoben, liegt sie danach darueber und wird
mitgenommen, sofern sie vollstaendig enthalten ist. Gruppen werden gemeinsam
bewegt; Handschrift vollstaendig innerhalb von Notizen, Rechtecken und Ellipsen
folgt dem jeweiligen Objekt, auch beim Skalieren. Einzelne normale Rahmen aendern
ihre Groesse weiterhin ohne Inhaltsskalierung. Mehrfachauswahlen und Gruppen
skalieren gemeinsam proportional. Links lassen sich Rahmen direkt anspringen.
Verschachtelte Gruppen behalten beim Aufheben ihre inneren Gruppen.

Neue Pfeile rasten weder an Objekten noch am Raster ein. Bereits gespeicherte
Andockungen bleiben kompatibel und folgen ihren Zielen. Beim Loeschen eines
Ziels bleibt ein alter angedockter Pfeil an seiner letzten Position stehen.
Rueckgaengig kann Ziel und Andockung gemeinsam wiederherstellen.

Ausrichten/Verteilen behandelt Gruppen und ausgewaehlte Rahmen als Einheiten.
Fuer Ausrichten sind zwei, fuer gleichmaessiges Verteilen drei unabhaengige
Einheiten noetig. Ueberlappende Rahmen-/Gruppen-Einheiten werden nicht
stillschweigend verzogen, sondern mit einer Meldung abgelehnt.

### Verlauf und Zusammenarbeit

Rueckgaengig betrifft **eigene Objektaktionen in diesem Tab**, einschliesslich
Zeichnen, Radieren, Loeschen, Gruppen und Mehrfachverschieben. Bis zu 100
Schritte und ca. 16 MiB Verlauf bleiben erhalten; sehr grosse Aktionen koennen
dieses Limit ueberschreiten (mit Hinweis). Boardwechsel und Neuladen leeren
den Verlauf. Kommentare und Timer haben keinen Objekt-Rueckgaengig-Verlauf.
Fremde Aenderungen an beteiligten Objekten blockieren einen veralteten
Rueckgaengig-Schritt, statt sie zu ueberschreiben.

Gruppenaktionen werden serverseitig **atomar** ausgefuehrt: Entweder werden
alle beteiligten Objekte gespeichert oder bei einem Konflikt keines davon.
Live-Mauszeiger sind fluechtige Anwesenheitsdaten, keine gespeicherten
Bewegungsprotokolle. Inaktive Zeiger verschwinden nach etwa 15-20 Sekunden.
Der Timer wird pro Board lokal auf dem Server gespeichert und zwischen den
Clients synchronisiert. Die Anzeige gleicht ihre Uhr mit dem Server ab.
Alle Projektmitglieder duerfen den Timer bedienen; konkurrierende Aktionen
erzeugen einen Konflikthinweis.

### Bilder, Kommentare und Export

Bilder werden vom eigenen Rechner oder aus der Zwischenablage geladen, im Browser
verkleinert (laengste Seite maximal 1200 Pixel) und als PNG neu kodiert.
Maximal 10 MiB Quelldatei und 40 Megapixel; eingebettetes PNG maximal 1 MiB.
Bei Bedarf wird weiter verkleinert. Keine externen Bild-URLs oder SVG-Uploads.
Bilder werden in SQLite und im JSON-Export eingebettet, es gibt keine
externen Asset-Server.

Kommentare sind einfache Textkommentare an einem Objekt. Autor und Zeitpunkt
werden vom Server vergeben. Eigene Kommentare bzw. als Administrator alle
Kommentare koennen geloescht werden. Kommentare geloeschter Objekte bleiben
fuer eine moegliche Wiederherstellung erhalten. Importierte Kommentare sind
als Import markiert und geben sich nicht als authentifizierte Autoren aus.

JSON-Export verwendet Formatversion 2; alte Version-1-Dateien bleiben
importierbar. Sperren und Ebenenpositionen sind optionale Objektfelder;
aeltere Version-2-Anwendungen erhalten diese neuen Felder beim Import
nicht. Deshalb alle Teilnehmer auf denselben aktuellen Stand bringen.
Version 1 der Anwendung kann neue Version-2-Exporte nicht
oeffnen. PNG-Export beinhaltet das gesamte Board einschliesslich Zeichnungen,
Rahmen und Bildern, nicht die Kommentar-Seitenfelder. Grosse Boards werden
auf maximal 8192 Pixel Kantenlaenge und 16 Megapixel herunterskaliert.

Verschieben/Groessenaendern wird beim Loslassen gespeichert. Textaenderungen
im direkten Editor werden beim Verlassen oder mit Strg+Enter gespeichert,
im Eigenschaftenfenster weiterhin mit **Uebernehmen**. Bei einem Konflikt
oder Verbindungsfehler bleibt der direkte Textentwurf erhalten; zum
Uebertragen den Entwurf kopieren, mit Esc schliessen und nach Pruefung des
aktuellen Serverstands erneut bearbeiten. Ein Verbindungsfehler wird
angezeigt; nicht bestaetigte Aenderungen gelten als **nicht gespeichert**.
Freihandstriche werden lokal sofort angezeigt und beim Loslassen in einen
Speicherpuffer gestellt. Neue Striche und Zweifingergesten warten nicht auf
die Serverantwort. Der aktive Strich hat eine eigene SVG-Vorschau; nicht
bei jeder Stiftbewegung wird das gesamte Board neu aufgebaut. Der Puffer
sendet nacheinander begrenzte Pakete; Rueckgaengig bleibt je Einzelstrich
moeglich. Erst **Auf eurem Server gespeichert** bestaetigt die Speicherung.

Bei Fehlern bleiben unbestaetigte Striche sichtbar. **Speichern erneut
versuchen** gleicht zuerst den Serverstand ab, damit eine verlorene Antwort
nicht zu doppelten Strichen fuehrt. **Ungespeicherte Striche sichern**
exportiert nur die gepufferten Striche als separates UniBoard-Dokument
(bei Bedarf mehrere Dateien). Diese Sicherung spaeter als neues Board
importieren; sie ersetzt nicht den Export des bereits gespeicherten Boards.
Vor Boardwechsel, Praesentation, normalen Exporten oder Abmeldung muss der
Puffer gespeichert sein. Bei abgelaufener Sitzung zuerst die ungespeicherten
Striche sichern, dann neu laden und anmelden.

Der Puffer liegt **nur im Arbeitsspeicher dieses Tabs**, nicht dauerhaft im
Browser. Er ist kein vollstaendiger Offline-Modus. Bei App-/Browserabsturz
oder Entladen durch iPadOS koennen ungesicherte Striche verloren gehen;
eine Browserwarnung beim Verlassen ist nicht auf jedem Geraet garantiert.
Vor Schliessen auf den Speicherstatus achten und bei Fehlern lokal sichern.

Mehrere Personen koennen unterschiedliche Objekte gleichzeitig bearbeiten.
Bei gleichzeitiger Aenderung desselben Objekts gewinnt die erste gespeicherte
Version; die zweite Anfrage erhaelt einen sichtbaren Konflikt, statt die
erste still zu ueberschreiben. Bei Textentwuerfen kann nach Vergleich mit
dem aktuellen Servertext bewusst erneut gespeichert werden.

Bewusste Grenzen: maximal 200 Boards, 2000 sichtbare Objekte je Board,
2000 Zeichen je Objekt/Kommentar, 4096 Punkte je Strich, 500 Kommentare je
Board (einschliesslich erhaltener Kommentare geloeschter Objekte),
100 Live-Verbindungen insgesamt / 8 je Konto. JSON-Import maximal 32 MiB.
Der Server begrenzt auch die Gesamtdatenmenge pro Board so, dass sein
formatierter JSON-Export wieder importiert werden kann. Sehr umfangreiche
Bilder-/Zeichensammlungen auf mehrere Boards aufteilen.
Geloeschte Objekt-IDs und Versionsnummern bleiben als Tombstones erhalten.
Nur explizite, versionsgepruefte Wiederherstellungen koennen sie reaktivieren.
Regelmaessig exportieren! Nicht enthalten: Abstimmungen, private Boards,
Versionsarchiv, PDF-Export und Miro-Dateiimporte.

## Upgrade von Version 1

Vor dem Upgrade den Server beenden und das **gesamte Datenverzeichnis**
sichern (beim Windows-Starter normalerweise `%LOCALAPPDATA%\UniBoard\data`).
Die Anwendung uebernimmt vorhandene Konten, Sitzungen und Boards. Beim
ersten Start von Version 2 werden transaktional zusaetzliche Tabellen fuer
Kommentare/Timer erstellt und die Schemaversion auf 2 gesetzt.
Anschliessend die Browser mit Strg+F5 neu laden.

Ein Rueckwechsel auf die alte Anwendung erfordert auch die Wiederherstellung
der zugehoerigen Version-1-Datensicherung. Niemals eine neuere Datenbank
einfach mit einer aelteren Anwendung oeffnen oder die Schemaversion von Hand
zuruecksetzen. Es werden weiterhin keine automatischen Updates ausgefuehrt.

## Programmierumgebung und Aufbau

Empfehlung: **Visual Studio Code**, TypeScript und die mitgelieferte
Node.js-Laufzeit. VS Code ist nur zum Entwickeln noetig, nicht zum Betrieb.

```text
src\model.ts          Gemeinsames Datenmodell und Eingabevalidierung
src\geometry.ts       Andockpunkte, Rahmengeometrie und Strich-Treffertests
src\whiteboard.ts     Ebenen-Mitnahme, Gruppenverschachtelung, Polygon- und Teilradiergeometrie, Textbereiche
src\input.ts          Stift-/Touchkontakte, Handballenschutz und Zoomgeometrie
src\server.ts         HTTP(S), Konten, Sitzungen, SQLite, Live-Ereignisse
src\client.ts         SVG-Whiteboard, Werkzeuge, Navigation, lokale API
public\index.html    Oberflaeche ohne externe Ressourcen
public\styles.css    Eigenes responsives Design
tests\server.test.mjs Automatisierte Integrationstests
tests\input.test.mjs  Touch-/Stiftprioritaet und Mittelpunkt-Zoom
tests\browser.test.mjs Optionale WebKit-Pruefung fuer Eingabe und Speicherpuffer
dist\                Gebauter Server und Browsercode
data\                Datenbank bei direktem Node-Start oder aelteren Installationen
.runtime\            Portable Laufzeit und versionierte Werkzeugarchive
```

Der Browser laedt HTML/CSS/JavaScript nur vom eigenen Server.
Schreibvorgaenge laufen ueber eine authentifizierte JSON-API.
**Server-Sent Events (SSE)** verteilen bestaetigte Aenderungen an die anderen
Browser; nach Unterbrechung wird der aktuelle Stand neu geladen.
SQLite speichert Konten, Boards und Objekte lokal und transaktional.
Objektversionen verhindern unbeabsichtigtes Ueberschreiben.
Es werden keine Pakete zur Laufzeit benoetigt: nur die Node.js-Standardbibliothek.
Bewusst kein schweres UI-Framework oder externer Whiteboard-/Cloud-SDK.

Build und Tests:

```powershell
.\Entwickeln.ps1
.\Entwickeln.ps1 -Test
```

Die optionalen WebKit-Regressionspruefungen in `tests\browser.test.mjs`
benoetigt eine separat installierte Playwright-Version mit WebKit
(geprueft mit Playwright 1.58.2). `UNIBOARD_PLAYWRIGHT` auf den absoluten
Pfad zu deren `index.mjs` setzen und danach `.\Entwickeln.ps1 -Test`
ausfuehren. Ohne diese Variable werden nur diese Browsertests ausdruecklich
uebersprungen. Produktions- und Render-Abhaengigkeiten bleiben unveraendert.
Die Tests pruefen die kompakte Oberflaeche am Desktop und iPhone sowie
WebKit mit iPad-Viewport, native Einzel-Touches und
synthetische Mehrfinger-/Stiftkontakte; er ersetzt keinen Apple-Pencil-Test
auf einem echten iPad.

Werkzeuge sind fest versioniert: TypeScript 5.9.3, `@types/node` 24.10.1,
`undici-types` 7.16.0. `package-lock.json` verwendet offizielle npm-URLs mit
festen Versionen und Integritaetspruefsummen, damit auch Render bauen kann.
Lokal sind die geprueften npm-Archive weiterhin in `.runtime\packages`
archiviert. `Entwickeln.ps1` laedt diese bei fehlenden Werkzeugen zuerst
in den npm-Cache und stellt die Abhaengigkeiten dann offline wieder her.
Fuer einen frischen Online-Checkout: `npm ci --include=dev --ignore-scripts`,
danach `npm run build` bzw. `npm test`. Keine `latest`-Abfrage
oder Downloads beim Start. Node.js 24.11.1 wurde gegen die offizielle
SHA-256-Datei geprueft. Die Entwicklung verwendet bewusst eine bekannte,
passende TypeScript-Version statt wechselnder Major-Versionen.

## Offline wiederherstellen und langfristig archivieren

1. Server beenden (Strg+C).
2. Den **gesamten** Projektordner einschliesslich versteckter `.runtime`,
   `dist`, `public`, `package-lock.json` und dem Datenverzeichnis sichern.
   Beim Windows-Starter zusaetzlich `%LOCALAPPDATA%\UniBoard\data` sichern,
   beziehungsweise das abweichend konfigurierte `DATA_DIR`.
3. Den unveraenderten Ordner auf einem kompatiblen Windows-x64-System
   wiederherstellen und `Start.cmd` ausfuehren. Ein Build oder npm ist
   fuer den normalen Betrieb nicht erforderlich.
4. Falls `node_modules` fehlt und neu gebaut werden soll, stellt
   `Entwickeln.ps1` die Werkzeuge aus den lokalen Archiven offline wieder her.
5. Zusaetzlich regelmaessig Boards per JSON exportieren. JSON enthaelt keine
   Konten/Sitzungen und ersetzt keine Datenbanksicherung.

SQLite im WAL-Modus niemals durch Kopieren nur der Hauptdatei waehrend des
Betriebs sichern. Nach sauberem Serverstopp das ganze Datenverzeichnis
sichern. Backups enthalten sensible Konten-/Boarddaten und sind zu schuetzen.
Die Anwendung startet bei einer anderen Datenbankschemaversion nicht
stillschweigend mit leeren Daten.

**Eine Garantie "funktioniert fuer immer" ist technisch nicht moeglich.**
Feste Versionen verhindern Produktveraenderungen, nicht Hardwaredefekte,
Browseraenderungen, Zertifikatsablauf oder neu entdeckte Sicherheitsluecken.
Fuer moeglichst reproduzierbare Vorfuehrungen zusaetzlich eine komplette
Windows-/Linux-VM mit kompatiblem Browser archivieren (Lizenzen beachten)
und die Wiederherstellung regelmaessig testen. Das mitgelieferte Laufzeitpaket
ist fuer Windows x64; andere Systeme benoetigen die passende archivierte
Node.js-Laufzeit. Ungepatchte Software nur isoliert betreiben. Diese
Projektbasis ist kein gepruefter Ersatz fuer eine produktionsreife Plattform.

## Durchgefuehrte Pruefungen

- TypeScript-Build und 33 automatisierte Tests erfolgreich; der optionale
  WebKit-Test benoetigt die oben beschriebene externe Playwright-Installation:
  Einrichtung/Anmeldung/Rollen, Speicherung nach Neustart, Objektkonflikte,
  Live-Verteilung/Abmeldung, Eingabe- und Ursprungspruefung sowie maximaler Import,
  Migration von Schema 1, atomare Mehrfachaktionen, Andockung/Wiederherstellung,
  eingebettete Bilder, Kommentarrechte, Import-Autoren, Timer und Anwesenheit.
- Professor-Erweiterungen: Ebenenabhaengige Rahmen-Mitnahme, unabhaengige
  16:9-Folien, verschachtelte Gruppen, Teilradieren mit exakten Schnittpunkten,
  Polygonauswahl, Textbereichsformatierungen und deren Verschiebung beim
  Bearbeiten sowie Speicherung/Neustart/Import der neuen Objektfelder.
- Aktuelle integrierte Browserpruefung: Notiz per Klick und Speichern beim
  Verlassen ohne rechtes Eigenschaftenfenster; markierte Textbereiche mit
  Fett/Kursiv/Groesse; Rahmen nimmt alte Handschrift nicht mit, danach auf ihn
  verschobene Handschrift dagegen schon; Gruppen mit zwei und drei Mitgliedern
  nach Aufheben der aeusseren Fuenfergruppe; ein gemeinsamer Skaliergriff;
  Polygonauswahl; Notiz-Handschrift mit 8-px-Staerke und Teilradieren zu zwei
  Fragmenten; Bild-Paste-Ereignis mit eingebettetem PNG; Kommentar beim Hover;
  nummerierte Praesentationsnavigation mit Ausschnitt und Ansichtswiederherstellung.
- Form-Erweiterung: Sicher eingeschriebene und zentrierte Textbereiche fuer breite,
  hohe und kleine Ellipsen; Rechteck-/Ellipsen-Handschrift mit Importvalidierung.
  Browserpruefung fuer direkten Klick, Farbvorlagen, beide Groessenpfeile, Auto
  und Speicherung bei Notizen, Rechtecken und Ellipsen; Ellipsentext mit
  gemessener horizontaler/vertikaler Zentrierung und innerhalb der Form.
- Linienerkennung: Tests fuer horizontale, vertikale, diagonale und rueckwaerts
  gezeichnete Linien bei verschiedenen Zoomstufen; Ablehnung kurzer Striche,
  Kurven, Ecken und Rueckwegen. Der optionale WebKit-Test umfasst kurzes Pausieren,
  Halten mit Zittern, Speicherung als Zwei-Punkt-Strich, Rueckgaengig,
  Wiederaufnahme der Freihandzeichnung und Abbruch.
- Integrierter Browser: vor/nach der Halteschwelle gemessene Vorschau,
  unveraenderte diagonale Endpunkte trotz Zittern, Zwei-Punkt-Speicherung,
  Rueckgaengig, Weiterzeichnen, Abbruch, Werkzeugwechsel und zusammengefasste
  Bewegungsereignisse geprueft. Mauszeichnung, Kurven und kurze Pausen bleiben
  Freihand; eine gehaltene Linie im Notizzettel behaelt ihre Zettelzuordnung.
- Browserpruefung: Freihand mit Maus, Radieren, Rueckgaengig/Wiederholen,
  Mehrfachauswahl, Gruppieren/Aufheben, Kopieren/Einfuegen/Duplizieren,
  Rahmen samt Inhaltsverschiebung, angedockte Pfeile, Kommentare, Timer,
  Ausrichten/Verteilen und Raster. Ausserdem Text, Verschieben, Groessenaendern,
  Zoom, Loeschen, Synchronisierung zwischen zwei Ansichten, bewusste Aufloesung
  eines Textkonflikts und Fehlermeldung bei simuliertem Verbindungsabbruch.
- JSON-Exportinhalt und Import ueber die Oberflaeche geprueft.
  PNG-Erzeugung einschliesslich Pixelpruefung eines eingebetteten Bildes geprueft.
  Der native Download-Speicherdialog konnte im integrierten Testbrowser nicht
  automatisiert bestaetigt werden.
- Offline-Paketwiederherstellung mit leerem npm-Cache erfolgreich.
- Touch-Erweiterung: Tests fuer kombiniertes Verschieben/Zoomen samt
  Zoomgrenzen, Kontaktwechsel, Stiftvorrang, Hover, grosse Kontakte und
  Sperre bis zum Abheben. Browserpruefung mit echten Chromium-Eingabeereignissen:
  Pinch/Pan ohne versehentliche Striche, Abbruch von Notiz-/Form-/Radier-
  Vorschauen, Fingerzeichnen, gleichzeitiger Stift-/Touchkontakt.
- Praesentation im Browser geprueft: sichtbare Navigation,
  Rahmenreihenfolge, Tastensteuerung, Bearbeitungssperre,
  Wiederherstellung der Arbeitsansicht und natives Vollbild.
  Bei 390 Pixel Bildschirmbreite: volle Boardbreite, Projektleiste,
  erreichbares Stiftwerkzeug, Pinch und Praesentationsnavigation.
- iPad-Korrektur: WebKit mit absichtlich blockierter Speicheranfrage:
  fuenf Striche bleiben sichtbar und werden anschliessend vollstaendig
  gespeichert; einzelne Undo-Schritte auch nach Sammelspeicherung.
  Stift-Hover und grosse Fingerkontakte blockieren Pinch/Pan nicht.
  Fehlerpuffer, JSON-Notfallsicherung, erneuter Versuch nach Netzwerkfehler,
  verlorene Antwort ohne Duplikate und native WebKit-Einzeltouches geprueft.
- Zusaetzlich native Chromium-Eingabeereignisse: zehn Stiftstriche bei
  blockierter Speicheranfrage, danach unmittelbarer Pinch mit breiten
  Fingerkontakten und gleichzeitigem Stift-Hover. Alle zehn Striche
  wurden nach Freigabe der Anfrage gespeichert.

Noch vor Ort pruefen: physischer Tablet-Stift, echte Verbindung zwischen zwei LAN-Rechnern,
Firewallregeln und gegebenenfalls das lokal ausgestellte TLS-Zertifikat.
Node.js 24.11.1 meldet fuer sein eingebautes SQLite-Modul eine
`ExperimentalWarning`. Diese Meldung ist in der fixierten Laufzeit erwartet
und kein Speicherfehler.
