import { BaseApp } from '@zeppos/zml/base-app'

// The menu the Core sent (GET /watch/view), shared by every page: the home
// page fetches it, folder pages read their part of it.
App(
  BaseApp({
    globalData: { view: null },
    onCreate() {},
    onDestroy() {},
  }),
)
