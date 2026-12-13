# Affiliate link persistence and direct-entry questionnaire (SYNTHETIC)

1. `/start ref_CREATOR` → Welcome to M_S Trading! / እንኳን ወደ M_S Trading በደህና መጡ! / Please select your preferred language. / እባክዎ የሚመርጡትን ቋንቋ ይምረጡ።  Buttons: [🇪🇹 አማርኛ] [English]
   DB: {"acquisition_source":"influencer1","attribution_method":"affiliate_link","attribution_affiliate_id":"aff1","language":null}
2. taps [🇪🇹 አማርኛ] → እንኳን ወደ M_S Trading በደህና መጡ! / Trading Masterclass / የመመዝገቢያ ክፍያዎ 3,000 ETB ነው።  Buttons: [አሁን ይመዝገቡ] [ስለ ማስተርክላሱ] [ድጋፍ ያግኙ]
   DB: {"acquisition_source":"influencer1","attribution_method":"affiliate_link","attribution_affiliate_id":"aff1","language":"am"}
3. `/start ref_CREATOR` again → እንኳን ወደ M_S Trading በደህና መጡ! / Trading Masterclass / የመመዝገቢያ ክፍያዎ 3,000 ETB ነው።  Buttons: [አሁን ይመዝገቡ] [ስለ ማስተርክላሱ] [ድጋፍ ያግኙ]
4. `/language` → [English] → Your language has been updated to English. / Welcome to M_S Trading! / Trading Masterclass / Your enrollment fee is 3,000 ETB.  Buttons: [Register Now] [About the Masterclass] [Contact Support]
   DB: {"acquisition_source":"influencer1","attribution_method":"affiliate_link","attribution_affiliate_id":"aff1","language":"en"}
5. [Register Now] → Your registration has been completed. / Enrollment ID: **********4an6 / Enrollment fee: 3,000 ETB. / Your enrollment is pending payment verification.  Buttons: [Payment Information] [Submit Receipt] [Contact Support]
   enrollment price_minor: 300000

6. Another user, `/start ref_NOTAREALCODE` → [English] → Welcome to M_S Trading! / Trading Masterclass / We could not recognize that link. How did you hear about our masterclass?  Buttons: [Influencer 2] [M_S Trading]
7. taps [M_S Trading] → Your enrollment fee is 3,300 ETB.
