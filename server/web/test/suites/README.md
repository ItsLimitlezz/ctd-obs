# Test suites

Every `*.mjs` file here is run by `../run.mjs` after the core checks, against the same fake obs-websocket. Each lane
keeps its checks in its own file (`w2-filters.mjs`, …), so lanes never edit `run.mjs`.

```js
// test/suites/w2-filters.mjs
export default async function ({ page, phone, fake, check, until, sleep, answer, openNav, asked }) {
  // page: a signed-in desktop page (1440×900), fresh for this suite; phone(): a signed-in 390×844 page
  await openNav(page, 'filters');
  check(await until(() => page.isVisible('#filters')), 'W2: Filters opens');
}
```

`check(cond, what)` records a pass or a failure; any page error during the suite fails it. Pages are closed for you.
