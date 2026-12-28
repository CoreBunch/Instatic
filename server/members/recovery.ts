// A restored database must not revive browser sessions, emailed links,
// or app credentials from the source. Keep member profiles and app settings.
export const memberCredentialRevocations = {
  member_sessions: 'delete from member_sessions',
  member_tokens: 'delete from member_tokens',
  member_app_codes: 'delete from member_app_codes',
  member_app_tokens: 'delete from member_app_tokens',
}
