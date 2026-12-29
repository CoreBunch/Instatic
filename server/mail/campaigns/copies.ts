/**
 * What a copy of a site does with the campaigns that were running in it:
 * nothing, until its owner says so there. The copy has the same members and
 * the same connector, so both sites would write to everyone.
 *
 * The statements run on a database file nobody has open and on Postgres
 * alike, and doing them twice changes nothing. Email already in the queue
 * needs no more: it goes back to its campaign when that is paused.
 */
const HELD = 'This site is a copy, or was put back from a snapshot.'
const TWICE = 'members get these emails twice if the original site sends them too.'

/** By the table each one changes. A copy from an older release may not have it. */
export const holdCampaigns = {
  mail_automations: `
    update mail_automations set status = 'paused', last_error = '${HELD} Before you switch this on: ${TWICE}'
     where status = 'active'`,
  // One that has not begun has nothing to resume: it is a draft to schedule again.
  mail_broadcasts: `
    update mail_broadcasts
       set last_error = case when status = 'sending' then '${HELD} Before you resume: ${TWICE}' else '${HELD} Before you schedule this again: ${TWICE}' end,
           send_at = case when status = 'sending' then send_at end,
           status = case when status = 'sending' then 'paused' else 'draft' end
     where status in ('sending', 'scheduled')`,
}
