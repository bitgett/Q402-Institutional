/**
 * /api/relay's code for "a transaction may be out, but we couldn't confirm
 * it". Whoever sees it must not sign and send the same payment again.
 */
export const SETTLEMENT_UNCONFIRMED = "SETTLEMENT_UNCONFIRMED";
