# UI

Look and layout of the editor. Product behavior is in the root `AGENTS.md`. How the window, server, and terminal are wired is in [architecture.md](architecture.md).

The brushstroke easel is the app icon in the desktop launcher, title bar, and browser favicon. The [original artwork](../easel-icon-brushstroke.png) is in the repository root.

![Brushstroke easel](../web/public/brushstroke-easel.png)

## Layout

The main window contains the toolbar, menus, Cards and Set info tabs, and the workspace. File holds New set, Open set, Import MSE set, Export MTGJSON, and Close set. Edit holds Undo and Redo. Cards holds New card, Delete card, and Set illustration. Tauri adds a custom main-window title bar and native file dialogs.

The Cards workspace has four panes.

| Pane | Contents |
| --- | --- |
| Card Preview | The selected face's rendered image, scaled to the available space |
| Card Fields | Text boxes and other controls for the selected face, including layout-specific rules fields |
| Card List | Sortable and filterable card and token faces with configurable JSON field columns |
| Terminal | A shell or coding tool running in the set folder |

Drag the divider between docked panes or focus it and use the arrow keys to resize. Pop out opens a native window in Tauri and a browser window or tab from the localhost view. Dock back or close the detached window to restore it. The detached views share the main workspace's selection and drafts, and the terminal continues the same shell session as it moves.

### Card List

The default columns are Name, Cost, Mana Value, Type, P/T, Rarity, Number, and Color. Right-click the column headers or choose **Columns…** to open the scrollable picker. Visible columns appear in grid order, followed by hidden columns alphabetically. The default eight are highlighted in both groups. Check or uncheck boxes, then choose **OK** to apply the changes. The picker stays in the same order while you make selections. **Cancel** discards pending changes.

Click a column label to cycle through ascending, descending, and the original collector order. Type in the filter below a column label to find case-insensitive matches within its displayed values. When several filters are active, a row must match all of them. Hiding a column clears its filter and any active sort on it. Opening a set clears the filters.

Drag a label to reorder its column and drag the right edge of a header to resize it. With a header label focused, Alt+Left or Alt+Right moves the column. With a header edge focused, the arrow keys resize it. Column settings last for the editor session and follow the workspace when the list is popped out and docked again.

The picker includes known MTGJSON and Studio fields and discovers extra fields in the open set's card and token JSON. Nested labels show their path. An `[]` suffix means the column collects that field across the objects in an array, such as **Rulings[] › Text**. Arrays display their values together, and objects display as compact JSON.

### Editing

New card opens a layout chooser. Choose Token to create a token and select its colors in Card Fields.

Rules, flavor, and structured ability fields accept `<i>italics</i>` and `<b>bold</b>`. Ctrl+I and Ctrl+B wrap the selection or insert a pair of tags at the caret. On macOS, Command+I and Command+B also work. The preview shows the formatting as you type. Linked layouts create two selectable faces. Use the Face control in Card Preview or Card Fields to switch both panes to the other face. A face's form shows the fields that apply to it, including loyalty abilities, Saga chapters, Class levels, or alternate stats. Transform and modal double-faced cards can select a template per face. The preview updates from the draft after a brief typing pause. It keeps the last valid image while a new render is in flight.

A field saves on blur or after a 400 ms pause. Ctrl+Z and Ctrl+Y, or the platform equivalents, use the shared server history once the current field is saved. Edits in a focused, unsaved field use the browser's input undo. The terminal handles its own keys.

Set info contains the set name, code, and design brief. The terminal stays available on that tab.

## Palette

Light is the default. Use **Dark mode** in the menu bar or on the browser connection screen to switch themes. The preference is remembered for the current localhost origin and shared with detached panes at that origin. A new server port starts with its own preference.

| Role | Light | Dark |
| --- | --- | --- |
| Workspace | `#F5F5F5` | `#101010` |
| Panes, menus, inputs, and terminal | `#FFFFFF` | `#1B1B1B` |
| Title bar, tabs, and pane headers | `#EAEAEA` | `#262626` |
| Primary text | `#111111` | `#FFFFFF` |
| Secondary text | `#555555` | `#C4C4C4` |
| Borders | `#B0B0B0` | `#707070` |
| Selection | `#DDDDDD` | `#424242` |

The terminal follows the active palette and displays shell colors in grayscale. Crucible previews display the original card frame and illustration colors.

## Typography

Beleren is used for the title bar, menu bar and dropdowns, toolbar, and tab strip. MPlantin is used for pane headings, labels, controls, and dialogs. Both fonts load from the pinned Crucible dependency and work offline after installation. The terminal uses Consolas where available with a monospace fallback. Operating system window borders and native file dialogs use the system typography.
