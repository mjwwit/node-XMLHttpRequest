# Third-party notices

## TypeScript DOM API documentation

API documentation in `src/xhr.ts` and `src/events.ts` is adapted from TypeScript 7.0.2's `lib.dom.d.ts`.

Copyright (c) Microsoft Corporation. All rights reserved.

Licensed under the Apache License, Version 2.0. See [licenses/TypeScript.txt](licenses/TypeScript.txt).

Source: https://github.com/microsoft/TypeScript/tree/v7.0.2

Descriptions retain their MDN reference links. Modifications explain Node-specific synchronous requests, timeouts, response parsing, credentials, constructor options and header behavior. Additional documentation describes this package's extensions and event handlers.

`lib.dom.d.ts` incorporates material from the W3C Document Object Model specifications (W3C License) and the WHATWG DOM Standard (Copyright © 2018 WHATWG (Apple, Google, Mozilla, Microsoft), licensed under the Creative Commons Attribution 4.0 International License). TypeScript's notices for that material are reproduced in [licenses/TypeScript-DOM-NOTICE.txt](licenses/TypeScript-DOM-NOTICE.txt). This package's documentation includes material derived from those works through `lib.dom.d.ts`, modified as described above.

The package's implementation remains covered by its MIT license. The Apache license applies to the adapted TypeScript documentation portions.

## Web Platform Tests

Selected XMLHttpRequest tests are adapted from [Web Platform Tests](https://github.com/web-platform-tests/wpt/tree/master/xhr). The tests are not part of the npm package.

Copyright © web-platform-tests contributors.

Licensed under the BSD 3-Clause license. See [licenses/WPT-LICENSE.md](https://github.com/mjwwit/node-XMLHttpRequest/blob/master/licenses/WPT-LICENSE.md).
