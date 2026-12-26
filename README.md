# Browser Scripts

## Getting started

Userscripts are small JavaScript programs that add features or change the behavior of websites. To run them, install a userscript manager for your browser:

| Extension | Firefox | Chrome |
| --- | --- | --- |
| Tampermonkey | [Install](https://addons.mozilla.org/firefox/addon/tampermonkey/) | [Install](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) |
| Violentmonkey | [Install](https://addons.mozilla.org/firefox/addon/violentmonkey/) | [Install](https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag) |
| Greasemonkey | [Install](https://addons.mozilla.org/firefox/addon/greasemonkey/) | — |

1. Install one userscript manager. In Chrome, enable user scripts in the extension's settings if required.
2. Open the **Open userscript** link below the script you want. Alternatively, copy the link and use your manager's install-from-URL option, if available.
3. Review the script and confirm installation in the manager.
4. Open or reload the website the script supports.

While this repository is private, access to the script links requires GitHub authorization, and automatic updates may not work.

## Script catalog

### FamilySearch Extractor

Helps prepare digitized historical records, such as parish registers and other archival documents, for offline research. Instead of collecting image links one frame at a time in the FamilySearch film viewer, you can get a list for an entire film or the specific pages you need.

- Open the compact floating panel using the icon in the top-right corner of the viewer. You can move or collapse it whenever it gets in the way.
- Select the first and last frame, inclusive; the default range covers the entire film.
- Customize filenames using a template, such as `{film}-{frame}.jpg`, with optional prefixes, suffixes, and zero-padded frame numbers (`{frame:4}`).
- Copy the selected image URLs to the clipboard, or open a separate HTML page containing links and their suggested filenames. The list can be used with a batch-download manager such as DownThemAll.

The script prepares links to images available in the viewer; it does not download the files itself.

[Open userscript](https://github.com/sentosango/browser-scripts/raw/refs/heads/main/familysearch-extractor.user.js)
