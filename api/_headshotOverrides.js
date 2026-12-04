// api/_headshotOverrides.js — verified ESPN athlete ids for names the matcher
// cannot disambiguate (brothers, cousins, Jr/Sr pairs). One map, imported by
// both /api/headshots (fixes the persisted DATA) and src/utils/headshotUtils.js
// (the last-resort DISPLAY guarantee). It used to be written out twice under a
// "keep in sync" comment. Pure data: safe in either bundle.
//
// Verify each id at https://www.espn.com/golf/player/_/id/{ID}
export const HEADSHOT_OVERRIDES = {
  'Alex Fitzpatrick': '4364865', // .../id/4364865/alex-fitzpatrick — Matt's brother
};
