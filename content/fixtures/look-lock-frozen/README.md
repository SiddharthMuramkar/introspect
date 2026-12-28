# Frozen Widget Samples

This directory holds isolated sample releases for **new widget kinds** added by future tickets.

Frozen samples live outside `content/fixtures/look-lock/` so they never appear on `/course`, `/topics/*`, or `/course/overview`. The look-lock suite activates each registered frozen sample in its own isolated release after all Course, Topic, Lesson, Topic Test, Mock Exam, and Debrief screenshots have been captured.

See `docs/look-lock.md` for how to add a frozen sample entry to `registry.json`.

`labs/` holds one sample Lesson with one Step per form of the two lab kinds (#138). Its capture files are in `tests/visual/frozen-labs/`, not in `registry.json`.
