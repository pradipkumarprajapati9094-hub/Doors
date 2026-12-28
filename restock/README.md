# Restock
Phone web app for refilling the cooler: tap photos of low items while walking, collect them all from the back room in planned trips, then tick them onto the shelf.

- Tap-first; the barcode scanner is mainly for adding products (an empty slot has nothing to scan).
- Photos and names come from Open Food Facts by barcode: up to 3 tries on 2 servers, and products saved without signal are filled in later. Otherwise take your own.
- Everything is saved on the phone (IndexedDB) and works offline after the first open.
- After changing any file, raise `V` in `sw.js` so phones get the update.
- The refill list clears itself after 10 hours unused (a new shift). Products, photos, barcodes and the Delivery list stay.
- No stock counts, sales or logins in version 1, on purpose.

## Shared store
`sync.js` shares products, photos and the delivery list through Firebase (Firestore + email sign-in). It stays off until `firebase-config.js` holds a project's config.
`firestore.rules` must be pasted into the project's Firestore rules: only approved members can read or write, and only one store can be created.
Refill lists are never shared. The phone's own copy is the working copy, so the app works offline and sends changes later.
