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

[FamilySearch](https://www.familysearch.org/) is a genealogy platform that provides access to digitized historical records, including parish registers, census records, and other archival documents. Its film viewer allows researchers to browse scanned pages. When studying an entire book or a particular range of pages, collecting individual image links manually can be time-consuming.

FamilySearch Extractor adds a compact panel to the film viewer to simplify this workflow. It is especially useful for genealogists who need to organize historical records for offline analysis.

- Extract links for an entire film or a selected range of frames, without collecting them one at a time.
- Customize filenames using film and frame numbers to keep the images organized and easy to identify.
- Copy the links or open a list with suggested filenames, ready to use with a batch-download manager such as [DownThemAll](https://www.downthemall.org/).

The script prepares links to images available in the viewer; it does not download the files itself.

[Open userscript](https://github.com/sentosango/browser-scripts/raw/refs/heads/main/familysearch-extractor.user.js)
