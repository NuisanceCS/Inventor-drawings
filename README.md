# Drawing Studio

Makes 2D engineering drawings from your Inventor parts and assemblies, the way you want them.

**Start it:** double-click **Drawing Studio** on the desktop (or the **Drawing Studio** shortcut in this folder).
It opens in its own window, and everything stops when you close it. Starting it again while it is open brings that window forward.

## Installing on a computer

Needs Windows 10 or 11 and Microsoft Edge. Autodesk Inventor is only needed to open `.ipt`/`.iam` files;
saved `.sdrw` drawings and STEP files open without it.

**The easy way:** download `DrawingStudio-Setup-<version>.exe` from the newest
[release](../../releases/latest) and run it. It installs for your Windows user only (no admin needed), with its own copy
of Python, a Start menu entry, an optional desktop shortcut, and double-click opening of `.sdrw` files.
Windows may warn that the installer is from an unknown publisher: click **More info → Run anyway**.
Installing a newer version over it keeps your settings and backups.

**From the source,** with [Python 3.14](https://www.python.org/downloads/):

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
3. **You dimension and export.** PDF (exact sheet size), SVG, or DXF. After a PDF, the folder it went to opens, unless it is open already. **Export → PDF of every open drawing** makes one PDF per tab, named like the tab, in a folder you pick. Drag the tabs at the bottom to reorder them.

## Save files (.sdrw)

- A `.sdrw` drawing holds the drawing **and its own copy of every model** you opened into it, even models
  with no views yet. It opens on any computer with Drawing Studio, without Inventor and without the part files.
- **Every change saves by itself** about a second after you make it. The bottom right corner shows "All changes saved".
  A new drawing is kept in `data\unsaved` and comes back next time, until you press **Save** and pick a file for it.
- Every save is written to a temporary file, read back and checked, then swapped in.
- Earlier versions are kept in `data\backups`: the one you opened, then one about every 10 minutes while you work
  (last 40 per drawing). Click empty sheet → **Earlier versions…** to open one in its own tab.
- If the file can't be written, or someone else changed it meanwhile, the app says so, keeps your changes safe on
  the side, and lets you choose.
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
| Resize the title block | Click a box in it, drag a corner or edge. The round handle at the top left resizes the whole thing. Untick a box on the right to take it off. **Use this layout for new drawings** makes it your default |
| Notes box | Beside the title block: click it, type on the right. In older drawings tick **Show the notes box** first |
| See inside | **Section view** → click through the part (snaps to the exact center line, shown in green) → 2nd point for direction → pick a side |
| Any angle | **New view** → spin freely or use the step buttons. Existing view: select → ⟲/⟳ 90° or **Change angle in 3D…** |
| Shaded view | Select the view → tick **Shaded**. Settings can turn it on for new views. Goes into PDF and SVG, not DXF (lines only) |
| Hidden / tangent lines | Select the view → tick/untick. Off unless you ask. |
| Dimension | **Dimension** → click a line, circle, arc, or two things → click empty space. `H` `V` `A` direction, `D` for Ø |
| Tolerance | Select the dimension → **Tolerance** on the right |
| A set length (e.g. 4 in from an edge) | Dimension from the point toward anything in that direction → type the length in **Length** on the right; the other end moves there. **Text under dimension** for a word like POLISH |
| Drag a drawing onto the window | It opens like any other; if its file is found on this computer (same name and contents), Ctrl+S saves straight into it |
| Dimension to a rounded corner as if it were sharp | **Dimension** → point at the rounding until a green X shows where the edges would meet → click. `S` switches between that corner and the radius. Works in the rows too |
| Distance between two circles | **Dimension** → click one circle, then the other → click to place. `E` switches centers / closest edges / farthest edges (or **Measure** on the right). Circles sharing a center give the wall thickness |
| Dimension from the edge of a circle | Circles snap at their top, bottom, left and right points (diamond marker) |
| Note | **Note** (`N`) → click where the text goes → type it on the right |
| Arrow on a note | Select the note → **Add arrow** → the arrow follows the cursor → click to place it, `Esc` to cancel. Move the view or dimension it points at and the note comes along |
| Symbols (°, Ø, ±, ⌴ …) | The buttons under a text box type the symbol where your cursor is. **More…** shows the rest |
| Hole note | Hole note (H) → click a hole → click where the note goes. Size, depth, counterbore, countersink, modeled thread and how many are filled in. Works on the side wall in a section view too. If you type your own text, `<>` stands for the automatic part. |
| Rows of dimensions | Baseline row (all from one edge), Chain row (end to end) or Ordinate row (numbers from a zero edge) → click each thing in turn → click empty space to place them all. |
| Bolt circle | Bolt circle → click one hole of the ring. Dimension on the dashed circle gives its size, marked B.C. |
| Shorten a long view | Break view → click where the cut-out piece starts → click where it ends. Dimensions keep the real length. Select the view → "Put it back" to undo. |
| Cut open a small area | Cutaway → click two corners on a view → pick the depth on the right. |
| Surface finish, GD&T, datums | Pick the tool → click the edge or hole → click where the symbol goes → set the values on the right. |
| More sheets | "+ Add sheet" above the drawing. To move a view: select it → "On sheet". Reorder or delete a sheet: click empty sheet → Sheet. PDF holds every sheet; SVG and DXF hold the one on screen. |
| Parts list and balloons | Parts list → "Put balloons on a view…" → click the view. Every part gets its number. Type over anything in the list. |
| Revisions | Revisions puts the table in the top right corner. Select it → "Add a revision". "Mark a change on the drawing…" adds the triangle. |
| Several drawings at once | Each open drawing has a tab at the bottom. `+` or `Ctrl+N` starts a new one, `✕` or middle-click closes it (and asks about unsaved changes) |
| Threads you didn't model | **Thread note** (`T`), or select a dimension → **Thread callout…** to put it under the number |
| Move a view label | Drag the "SECTION A-A" text. Select the view → **Put label back under the view** to reset |
| Horizontal vs along-the-line numbers | Nothing selected → Units → "Numbers run along the dimension line" |

Press **? Help** in the app for the full list and shortcuts.

## Files

- `app/inventor_bridge.py` talks to Inventor (COM API)
- `app/geometry.py` handles projection, sections and hatching (OpenCascade)
- `app/launch.py` starts the window and the engine, restarts the engine if it ever stops, and ends it with the window
- `app/window.py` is the window itself (Microsoft Edge without tabs or address bar)
- `app/server.py` is the engine (127.0.0.1 only, nothing leaves this PC)
- `app/drawing_file.py` writes and reads `.sdrw` files, earlier versions and drawings without a file
- `app/static/` is the drawing screen
- `installer/` and `.github/workflows/build.yml` make the Windows installer: push a tag like `v0.2.0` and GitHub builds it and attaches it to a release
- `cache/` holds exported STEP copies (safe to delete)
- `data/settings.json` holds your defaults, `data/log.txt` notes when the engine started or stopped
