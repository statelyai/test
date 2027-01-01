---
"@statelyai/test": patch
---

`createSut()` no longer drops the `accepted` and `agreement` options, and its event handlers may return a reply for `accepted` to check. An event with no handler now always fails the test, instead of counting as the app refusing it.
