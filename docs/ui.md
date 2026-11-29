# UI

Look and layout of the editor. Product behavior is in the root `AGENTS.md`. How the window, server, and terminal are wired is in [architecture.md](architecture.md).

The brushstroke easel is the app icon in the desktop launcher, title bar, and browser favicon. The [original artwork](../easel-icon-brushstroke.png) is in the repository root.

![Brushstroke easel](../web/public/brushstroke-easel.png)

## Welcome screen

The easel sits above the centered app title. Dark mode inverts the easel on the welcome screen and in the desktop title bar. **New Set** opens an Untitled Set with the code SET under `sets/<uuid>/` in the BSS support directory. New sets and empty imports start with one Grizzly Bear with blank illustration. The Card List selects its first row when a set opens, using the active column sorts or alphabetical order.

Choose **Import**, select a file or folder in the BSS picker, and click **Open**. The same picker is available in the desktop app and browser. It browses files on the machine running the BSS server. Double-click a folder or press Right Arrow on it to browse inside it. BSS opens an existing set folder in place and converts an MSE package into a managed set. The question-mark button beside Import lists both formats. An invalid selection opens an error dialog.

**Recently Opened** displays one column of equal-width tiles. The set symbol sits next to two lines with the set name, code, italic card count, and last-opened date. Tokens count as cards and linked faces count together. Click a tile to reopen the set. The list is ordered by last opened time, and unavailable or invalid sets are removed when the library is checked.

## Layout

The main window contains the menu bar, the workspace bar, and the panes of the open workspace. File holds New set, Open set, Import, Export MTGJSON, Save, and Close set. Edit holds Undo, Redo, Copy, Paste, Select All, Add Card, and Remove Card(s). Shortcut labels use Command on macOS and Ctrl on Windows and Linux, based on the operating system reported by the backend. Save sits on the right of that menu row, to the left of the Dark mode button, with a vertical divider between them. A status message can appear to the left of Save. Tauri adds a custom main-window title bar and native file dialogs. The title bar places the easel icon at the far left, then Boggled Set Studio - Set Name (CODE). Minimize, Maximize, and Close are wide icon buttons at the right. The window title on the taskbar is the set name and code, such as My Set Name (SET). With no set open, both titles read Boggled Set Studio.

The workspace bar holds a Cards box, a Set box, a Statistics box, and the Terminal button. Each box is a folder tab. Its name is a line of its own above the pane buttons. The open tab uses the workspace background and continues into that surface, so the two read as one piece. A pressed box is the workspace on screen. The buttons inside a box show and hide that workspace's panes from left to right. A pressed button shows its pane. Pressing it again hides the pane, and hiding a detached pane closes its window.

Cards opens with Card Preview, Card Fields, and Card List. Set Info and Keywords stay pressed, so those panes are there when Set opens. Placeholder stays pressed for Statistics. Terminal starts released. Showing Terminal places that pane at the right edge of whichever workspace is open. The shell, its scrollback, and the socket stay with that one pane as you move between workspaces.

| Pane | Contents |
| --- | --- |
| Card Preview | The selected face's rendered image, scaled to the available space |
| Card Fields | Text boxes and other controls for the selected face, including layout-specific rules fields and Set illustration |
| Card List | Sortable and filterable card and token faces with configurable JSON field columns |
| Set Info | The set name, code, design brief, managed text fields, and rarity icons |
| Keywords | A placeholder that reads hello world |
| Placeholder | A placeholder that reads hello world |
| Terminal | A shell or coding tool running in the set folder |

Drag the divider between docked panes or focus it and use the arrow keys to resize. The pop-out icon opens a native window in Tauri and a browser window from the localhost view. A detached pane has a dock icon that returns it to the workspace. Closing that window does the same. The X is the rightmost control. It hides the pane and releases the matching bar button. On a detached pane it also closes the window. Detached views share the main workspace's selection and drafts.

### Card List

The header shows *X cards - Y selected* beside the Card List title. The total includes cards and tokens across the set, and both counts treat a linked card as one card even when both faces are selected.

Hover a card row to highlight it. Selected rows keep a stronger highlight. Rest the pointer on a row to preload that card's preview.

Click a row to select that card and set the active column. That row becomes the anchor. Ctrl+click or Command+click toggles the row and moves the anchor there. Shift+click selects every visible row from the anchor through the clicked row. Ctrl+Shift+click or Command+Shift+click adds that range to the selection. Up and Down select the neighboring row. Shift+Up and Shift+Down extend the selection from the anchor. Left and Right change the active column. Type the start of a value to select the first matching row in the current sort and filter order. A short pause starts a new search. Card Fields and Card Preview follow the active card, which is the row targeted by the last click, toggle, or arrow.

With focus in the docked or detached Card List, press Ctrl+A on Windows or Linux, or Command+A on macOS, to select all rows that match the current filters. Select All in the Edit menu runs the same command. Text fields retain their usual Select All shortcut.

Add Card and Remove Card(s) sit on the right side of the Card List header, to the left of the pop-out icon and the X. A detached Card List keeps those commands, with a dock icon in place of pop-out. Remove Card(s) removes every selected card. A linked card takes its other face with it, in the same undo step as that card. Each selected card is its own undo step. The command is unavailable when no row is selected. Edit's Add Card (Ctrl+N) and Remove Card(s) (Delete) run the same commands. With the Cards workspace showing and the Card List pane open in that window, Ctrl+N opens Add Card and Delete removes the selected cards. Those keys leave text fields, the terminal, and open dialogs alone. Delete also does nothing when no card is selected. A detached Card List window handles the same keys. Command+N does the same as Ctrl+N on macOS.

When you switch cards, the previous preview stays visible until the new image loads.

With focus in the Card List, press Ctrl+C and Ctrl+V on Windows or Linux, or Command+C and Command+V on macOS, to duplicate the selected cards. The Edit menu offers the same Copy and Paste commands. Text inputs and the terminal keep their usual copy and paste. The docked and detached Card List share a clipboard for the open set. Copy captures the current editor fields and illustration for every selected card. Selecting either or both faces of a linked card copies the complete card once.

Paste selects the new cards and stages them until Save. Each new card gets the next collector number in its card or token sequence, with one number shared by its linked faces. Illustrations are copied to new files. Undo removes an entire paste in one step, and you can paste the same selection again.

The default columns are Name, Cost, Mana Value, Type, P/T, Rarity, Number, and Color. Right-click a column header to open the scrollable picker. When no columns are visible, right-click the empty list. Visible columns appear in grid order, followed by hidden columns alphabetically. The default eight are highlighted in both groups. Check or uncheck boxes, then choose **OK** to apply the changes. The picker stays in the same order while you make selections. **Cancel** discards pending changes.

The Cost column draws each braced symbol with the matching pip from the pinned Crucible release. The pips cover the symbols Crucible ships, including generic numbers, colored and colorless mana, hybrid and Phyrexian mana, twobrid, snow, variable costs, and symbols such as tap, energy, and infinity. `{B}` is the black pip. A symbol outside that set, such as `{100}` or a reversed hybrid `{U/W}`, stays in braces. Rules text, prototype costs, and every other column keep their text. Sorting, filtering, and type-ahead use the cost text.

Row text follows the Color column, which is the face's `colors` array. One mana color uses that color. Two or more, including a hybrid cost that produces two colors, use gold. An empty Color column is colorless, which covers basic lands and colorless artifacts. A colored artifact uses its mana color. The Cost column keeps the ordinary text color, so its pips stay as drawn. The side marker on a linked face uses the same color as the rest of its row. Light mode uses the Magic Set Editor list colors: white is tan, black is black, and colorless is brown. Dark mode keeps its own shades. Dark-theme white is cream. Dark-theme black is a swamp purple so it stays visible on a dark row. Dark-theme colorless is a lighter brown of that same shade.

| Card color | Light | Dark |
| --- | --- | --- |
| White | `#9C825A` | `#F3E6BF` |
| Blue | `#0040A8` | `#7EC0F8` |
| Black | `#000000` | `#E4D7EF` |
| Red | `#A80000` | `#FF9088` |
| Green | `#00A800` | `#54CC80` |
| Multicolor | `#826E00` | `#F0C24A` |
| Colorless | `#6D3E27` | `#D7A57A` |

The list starts in colored mode. Plain mode draws every row in the ordinary text color. A preference control can call `setRowTextMode` in `web/src/row-text.ts`. That choice is stored for the current localhost origin and shared with detached panes, in the same way as Dark mode.

Click the funnel beside a column label to open its filter. Type to find case-insensitive matches in the column text. A row must match every active filter. Click the **×** badge on a funnel to clear that column's filter. Hiding a column or opening another set clears the applicable filters.

The Card List defaults to alphabetical order by card name. The sort icon beside each funnel cycles through unsorted, ascending, and descending. Numbered badges show sort priority. The first column sets the order, and later columns break ties. Changing direction keeps the column's priority. Cycling back to unsorted or hiding the column removes it from the order. Clearing the last column sort restores alphabetical order. Sorting applies to the rows that match the filters.

Drag a column header left or right. The column follows the pointer, and the other columns slide aside once the pointer crosses into them. Release and the moved column settles into the open gap. A short drag that stays on the same header leaves the order unchanged. The label uses a grab cursor while the pointer is over it, and its border stays clear. With a header label focused, Alt+Left or Alt+Right moves the column. Drag the right edge of a header to resize it, or focus that edge and use the arrow keys. Column settings last for the editor session and follow the workspace when the list is popped out and docked again.

The picker includes known MTGJSON and Studio fields and discovers extra fields in the open set's card and token JSON. Nested labels show their path. An `[]` suffix means the column collects that field across the objects in an array, such as **Rulings[] › Text**. Arrays display their values together, and objects display as compact JSON.

### Editing

Add Card opens a layout chooser. Choose Token to create a token and select its colors in Card Fields. Set illustration, in Card Fields, chooses an image file for the active card.

Rules, flavor, and structured ability fields accept `<i>italics</i>` and `<b>bold</b>`. Ctrl+I and Ctrl+B wrap the selection or insert a pair of tags at the caret. On macOS, Command+I and Command+B also work. The preview shows the formatting as you type. Linked layouts create two selectable faces. Use the Face control in Card Preview or Card Fields to switch both panes to the other face. That choice selects the face on its own. A face's form shows the fields that apply to it, including loyalty abilities, Saga chapters, Class levels, or alternate stats. Transform and modal double-faced cards can select a template per face. The preview updates from the draft after a brief typing pause. It keeps the last valid image while a new render is in flight.

The editor stages field changes in server memory on blur or after a 400 ms pause. Ctrl+Z and Ctrl+Y, or the platform equivalents, undo and redo staged workspace operations. Edits in a focused field that has yet to be staged use the browser's input undo.

Click **Save** on the menu row or press Ctrl+S (Command+S on macOS) to write pending changes together, including new and deleted cards, illustrations, and Set info. The Save button is disabled when the editor matches disk. A yellow notice above the terminal warns that agent writes to the same files will overwrite unsaved changes. Direct file changes and ordinary API or CLI writes replace the affected drafts automatically. Other pending files remain staged.

Closing or switching sets in the editor offers **Save**, **Discard**, and **Cancel** if there are pending changes. Desktop window close uses the same prompt. A browser tab closing directly uses the browser's standard leave-page prompt. MTGJSON export reads the saved set, so use Save first to include pending edits.

Set Info contains the set name, code, design brief, and icon upload for each rarity. The default is the Crucible fire symbol for common, uncommon, rare, and mythic. Choose a PNG up to 1 MiB and 1024 × 1024 pixels for a rarity to replace that symbol on the card previews. Save writes the icons to the set folder. Keywords and Placeholder read hello world until those workspaces grow.

Lore, Art direction, and Notes appear in Set Info and on each card or token face in Card Fields. In **Manage text fields** under Set Info, select **Set** or **Cards and tokens**, enter a label such as **Balance notes**, and click **Add text field**. The new box appears in the corresponding pane. **Remove** removes the box and its text throughout that scope. Undo restores the field and its values before Save. Save writes the definitions and the affected JSON files together.

## Palette

Light is the default. The menu bar and the browser connection screen use a circular **Dark mode** button. Light mode shows the day symbol and dark mode shows the night symbol from the Full Magic Pack. Those are the Shadows over Innistrad transform icons, the sun on Aberrant Researcher and the moon on Perfected Form. The preference is remembered for the current localhost origin and shared with detached panes at that origin. A new server port starts with its own preference.

| Role | Light | Dark |
| --- | --- | --- |
| Workspace | `#F5F5F5` | `#101010` |
| Panes, menus, inputs, and terminal | `#FFFFFF` | `#1B1B1B` |
| Title bar, workspace bar, and pane headers | `#EAEAEA` | `#262626` |
| Primary text | `#111111` | `#FFFFFF` |
| Secondary text | `#555555` | `#C4C4C4` |
| Borders | `#B0B0B0` | `#707070` |
| Selection | `#DDDDDD` | `#424242` |

The terminal follows the active palette and displays shell colors in grayscale. Crucible previews display the original card frame and illustration colors.

## Typography

The editor UI uses MPlantin, including the title bar, menus, workspace bar, panes, and dialogs. The font loads from the pinned Crucible dependency and works offline after installation. The terminal uses Consolas where available with a monospace fallback. Operating system window borders and native file dialogs use the system typography.
