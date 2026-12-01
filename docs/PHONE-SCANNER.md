# Use a phone as the laptop's barcode scanner

1. On the laptop, open POS, an inventory adjustment, or the purchase order's Receiving panel. Choose **Scan with phone** beside the existing scanner button.
2. Open the phone's ordinary Camera app and scan the pairing QR. It opens the site's `/phone-scanner/` page. A copied phone link is also available.
3. The laptop automatically shows the paired state and returns to the workspace. The phone displays that workspace's title, including the PO number for receiving.
4. On the phone, tap **Start camera** and scan a printed product barcode. The phone waits until the laptop accepts or rejects it. The camera stops after a capture; tap Start camera for another item. Manual/USB input on the phone is also available.
5. Continue normal work on the laptop. POS scans add cart items, receiving scans add draft units, and inventory scans select the item. Receiving quantities still need confirmation, adjustments still need a reason and posting, and POS still requires verified Stripe test payment.

**Disconnect phone** ends pairing. Pairings last 10 minutes and also end when the laptop leaves the paired workspace. The receiving pair belongs to its particular PO; a closed/hidden receiving panel cannot accept input. Keep the laptop tab visible and finish any busy operation before scanning. Backgrounding the phone stops its camera. Opening a new pair on the laptop ends the previous one in that tab.

## Connections and retry behavior

The devices can use different networks. They need HTTPS and internet access to the project's existing Supabase Realtime service. No employee sign-in is required on the phone, and its camera permission is requested only after Start camera. The pairing QR grants temporary barcode input access to one laptop context; it does not transfer an employee login or permission to post ERP transactions.

A QR is generated locally using the existing ZXing dependency. Its random room and AES-256-GCM key are in the URL fragment, which hosting does not receive. The phone reads and removes that fragment from visible history and keeps the capability in memory only. Refreshing the phone requires a new laptop pairing. Treat the QR/link like temporary input access and share it only with the intended phone.

Both devices use a separate anonymous Supabase client for encrypted Broadcast messages. The relay never carries employee authentication tokens, prices, customer records or camera images. No table, RLS change, migration, edge function, new secret or new dependency is needed. Video decoding remains local to the phone. Supabase carries encrypted barcode messages, acknowledgements and connection heartbeats; scan messages are not posted into ERP tables.

One phone is accepted per pair. Messages have random request IDs and are serialized by the laptop. Its result cache binds each ID to its barcode. A retry reuses the original ID and returns the same result, so an acknowledgement lost after adding a cart/receipt unit cannot add it again. Rejected scans return the laptop's existing catalog/PO validation message. Unconfirmed scans block further scanning and expose **Retry same scan**. Review the laptop before ending a pair with an unconfirmed scan.

Invalid, expired, oversized, incorrectly encrypted or wrong-room messages are rejected. Host expiry is checked before applying input. Laptop business validation still determines whether the barcode is a sellable product, an inventory item, or a line on the selected PO. Actual writes retain their existing Supabase staff checks, stock checks and payment/receipt safeguards.

## Validation

Unit tests cover root/project pairing links, expiry, encryption/key and room isolation, tampering, request-ID binding, concurrent retries, failure caching and ordered input. Browser tests decode the rendered QR, feed an actual rendered product label through a synthetic camera on a separate phone context, observe the exact laptop POS item/quantity, drop a confirmation and retry without duplication, reject a second phone and inventory-only POS labels, populate a receiving draft without stock changes, end pairing on navigation, and reject missing links. Browser fixtures relay encrypted Realtime wire messages locally and block external ERP writes. A separate live relay probe verifies the project's public Realtime round trip without changing business data. Physical phone camera/paper performance should also be rehearsed on the actual demo devices.
