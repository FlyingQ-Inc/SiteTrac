export const DEFAULT_RECEIPT_SENDERS: string[] = [
  '@southwest.com', '@delta.com', '@united.com', '@aa.com', '@alaskaair.com',
  '@hilton.com', '@marriott.com', '@ihg.com', '@hyatt.com', '@wyndhamhotels.com', '@choicehotels.com',
  '@nationalcar.com', '@enterprise.com', '@hertz.com', '@avis.com', '@budget.com',
  '@loves.com', '@pilotflyingj.com', '@homedepot.com', '@lowes.com', '@graybar.com',
  '@doordash.com', '@uber.com', '@lyft.com', '@toasttab.com', '@squareup.com', '@square.com',
];

export const DEFAULT_RECEIPT_KEYWORDS: string[] = [
  'receipt', 'invoice', 'folio', 'itinerary', 'reservation', 'confirmation', 'e-ticket',
  'boarding pass', 'rental agreement', 'order summary', 'order total', 'payment received',
];

const XML_ENTITIES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
};

function xmlEscape(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[&<>"']/g, (character) => XML_ENTITIES[character]);
}

export function buildGmailFilterXml(forwardingAddress: string): string {
  const senders = '{' + DEFAULT_RECEIPT_SENDERS.join(' ') + '}';
  const keywords = '{' + DEFAULT_RECEIPT_KEYWORDS.map((word) => `"${word}"`).join(' ') + '}';
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:apps="http://schemas.google.com/apps/2006">
  <title>Mail Filters</title>
  <id>tag:flyingqforge.com,2026:sitetrac-gmail-filters</id>
  <updated>2026-12-14T00:00:00Z</updated>
  <author><name>SiteTrac</name></author>
  <entry>
    <category term="filter"/>
    <title>Mail Filter</title>
    <id>tag:flyingqforge.com,2026:sitetrac-receipts</id>
    <updated>2026-12-14T00:00:00Z</updated>
    <content/>
    <apps:property name="from" value="${xmlEscape(senders)}"/>
    <apps:property name="hasTheWord" value="${xmlEscape(keywords)}"/>
    <apps:property name="forwardTo" value="${xmlEscape(forwardingAddress.trim())}"/>
  </entry>
</feed>
`;
}

export function downloadGmailFilterXml(forwardingAddress: string): void {
  const url = URL.createObjectURL(new Blob([buildGmailFilterXml(forwardingAddress)], { type: 'application/xml' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mailFilters.xml';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const GMAIL_SETUP_STEPS: string[] = [
  'On desktop Gmail, open Settings, then See all settings, then Forwarding and POP/IMAP.',
  'Choose Add a forwarding address and paste your SiteTrac forwarding address.',
  'Open SiteTrac to retrieve the Gmail confirmation code or link. Confirm the address in Gmail.',
  'Download mailFilters.xml. In Gmail, open Filters and Blocked Addresses and choose Import filters.',
  'Select the XML file, review the receipt filter, and choose Create filters. Send a test receipt to verify it arrives.',
];

export const OUTLOOK_SETUP_STEPS: string[] = [
  'In Outlook on the web, open Settings, then Mail, then Rules.',
  'Add a rule and choose a receipt-related condition, such as subject or body includes receipt or invoice.',
  'Choose Forward to as the action and paste the SiteTrac forwarding address. Save the rule.',
  'Send a test receipt to verify it arrives. Your organization may require admin approval for external forwarding.',
];
