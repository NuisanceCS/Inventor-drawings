# Drawing Studio

Makes 2D engineering drawings from your Inventor parts and assemblies, the way you want them.

**Start it:** double-click **Drawing Studio** on the desktop (or the **Drawing Studio** shortcut in this folder).
It opens in its own window. Closing the window shuts it down a few minutes later.

## Installing on a computer

Needs Windows, [Python 3.14](https://www.python.org/downloads/) and Microsoft Edge. Autodesk Inventor is only needed
to open `.ipt`/`.iam` files; saved `.sdrw` drawings and STEP files open without it.

1. Download this repository (green **Code** button → **Download ZIP**) and unzip it.
2. Open a terminal in that folder and run these two lines. The second downloads a few hundred MB:

   ```
   py -3.14 -m venv .venv
   .venv\Scripts\python -m pip install -r requirements.txt
   ```
3. Double-click **Drawing Studio.vbs** to start it.

Settings, backups and model copies stay on the computer (`data` and `cache` folders) and are not part of this repository.

## How it works

1. **Inventor reads the file.** The app asks your installed Inventor to export an exact STEP copy plus the
   iProperties (part number, material, designer…). Your `.ipt`/`.iam` is never saved or changed:
   - a part is copied to a private work folder and Inventor opens the **copy**;
   - an assembly has to be opened in place (it finds its parts by path), but it is only exported and closed
     without saving;
   - either way the app checks the file's fingerprint (SHA-1) before and after, and stops with an error if
     anything changed. A file that's already open in Inventor is left open.
2. **The app makes the views.** An exact hidden-line engine (OpenCascade) projects the model from any angle,
   cuts sections, and finds the hatched faces.
3. **You dimension and export.** PDF (exact sheet size), SVG, or DXF.

## Save files (.sdrw)

- A `.sdrw` drawing holds the drawing **and its own copy of every model** you opened into it, even models
  with no views yet. It opens on any computer with Drawing Studio, without Inventor and without the part files.
- Every save is written to a temporary file, read back and checked, then swapped in. The previous version
  goes to `data\backups` (last 10 per drawing).
- If a part was changed in Inventor after the drawing was saved, the drawing opens with the saved copy and
  says so. Click empty sheet → **Models in this drawing** → **Update from part** to use the new shape.
- To open one: double-click it, drag it onto the app window, or use **Open drawing**. After a drag, the first
  Save asks where to put it, because the window isn't told which folder the file came from.
- Older `.drawing.json` drawings still open; the next Save writes them as `.sdrw`.

## Quick how-to

| I want to… | Do this |
|---|---|
| Start a drawing | **Open model** → pick an angle in 3D → click to place → move beside it and click for lined-up views |
| Switch inches / mm | The **in \| mm** switch at the top. Everything updates. |
| Any sheet size | **Sheet** → **Custom size…**, then type width and height on the right. Settings can make it the default. |
| Place a view again / of another model | Click empty sheet → **Models in this drawing** → **Place a view**. With no views, a card offers it. |
| Edit the title block | Click any box in it. The field opens on the right. **Save as my defaults** for next time. |
| See inside | **Section view** → click through the part (snaps to centers) → 2nd point for direction → pick a side |
| Any angle | **New view** → spin freely or use the step buttons. Existing view: select → ⟲/⟳ 90° or **Change angle in 3D…** |
| Hidden / tangent lines | Select the view → tick/untick. Off unless you ask. |
| Dimension | **Dimension** → click a line, circle, arc, or two things → click empty space. `H` `V` `A` direction, `D` for Ø |
| Tolerance | Select the dimension → **Tolerance** on the right |
| Distance between two circles | **Dimension** → click one circle, then the other → click to place. `E` switches centers / closest edges / farthest edges (or **Measure** on the right). Circles sharing a center give the wall thickness |
| Dimension from the edge of a circle | Circles snap at their top, bottom, left and right points (diamond marker) |
| Note | **Note** (`N`) → click where the text goes → type it on the right |
| Arrow on a note | Select the note → **Add arrow** → the arrow follows the cursor → click to place it, `Esc` to cancel |
| Several drawings at once | Each open drawing has a tab at the bottom. `+` starts a new one, `✕` or middle-click closes it (and asks about unsaved changes) |
| Threads you didn't model | **Thread note** (`T`), or select a dimension → **Thread callout…** to put it under the number |
| Move a view label | Drag the "SECTION A-A" text. Select the view → **Put label back under the view** to reset |
| Horizontal vs along-the-line numbers | Nothing selected → Units → "Numbers run along the dimension line" |

Press **? Help** in the app for the full list and shortcuts.

## Files

- `app/inventor_bridge.py` talks to Inventor (COM API)
- `app/geometry.py` handles projection, sections and hatching (OpenCascade)
- `app/server.py` is the local server (127.0.0.1 only, nothing leaves this PC)
- `app/static/` is the drawing screen
- `cache/` holds exported STEP copies (safe to delete)
- `data/settings.json` holds your defaults
