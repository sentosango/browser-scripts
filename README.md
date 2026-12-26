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

[FamilySearch](https://www.familysearch.org/) is a genealogy platform offering digitized historical records, including parish registers and census records.

FamilySearch Extractor simplifies collecting image links from the film viewer for offline research. Select an entire film or a range of frames, customize filenames, and copy or open the resulting list for batch downloading with tools like [DownThemAll](https://www.downthemall.org/). This saves time compared with collecting links individually.

[Open userscript](https://github.com/sentosango/browser-scripts/raw/refs/heads/main/familysearch-extractor.user.js)

### Habr Code Explainer Remover

[Habr](https://habr.com/) is a platform for technology articles and discussions. This script removes the code explanation interface from articles, keeping code examples free of that additional visual element.

[Open userscript](https://github.com/sentosango/browser-scripts/raw/refs/heads/main/habr-code-explainer-remover.user.js)

### VK Login Popup Remover

[VK](https://vk.com/) is a social network that displays login prompts and banners when browsing without signing in. This script removes intrusive sign-in invitations from publicly accessible pages and restores scrolling when needed.

[Open userscript](https://github.com/sentosango/browser-scripts/raw/refs/heads/main/vk-login-popup-remover.user.js)
