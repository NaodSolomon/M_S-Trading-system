# የቴሌግራም የውይይት ፍሰት — የተሻሻለ የአማርኛ ትርጉም ሰነድ

**M_S Trading Masterclass | Revised Amharic Localization (MC-INTEGRATION-005B)**

### የትርጉም መመሪያ እና መሰረታዊ ህጎች (Localization Rules)

* **ገለልተኛ አቀራረብ (Neutral Attribution):** ተጠቃሚው "ስለ ማስተርክላሱ እንዴት ሰሙ?" የሚለውን ጥያቄ ከመመለሱ በፊት ምንም አይነት የክፍያ መጠን፣ የቅናሽ ወይም የማስጠንቀቂያ መልዕክት አይታይም።
* **በአዝራሮች የሚመራ ፍሰት (Button-First UX):** ዋና ዋና እርምጃዎች በቴሌግራም አዝራሮች (Buttons) እንዲከናወኑ ተደርገው ተተርጉመዋል፤ ነገር ግን መደበኛ ትዕዛዞች (`/start`, `/register`, `/pay` ወዘተ) እንደተጠበቁ ናቸው።
* **ተለዋዋጭ መረጃዎች (Placeholders):** እንደ `{fee}`, `{masked_enrollment_id}`, `{provider}`, `{reference}`, `{expiry_date_time_EAT}` ያሉ የሲስተም መለያዎች እንዳሉ ተጠብቀዋል።

---

## 01 / በሪፈራል ሊንክ የሚገቡ ተጠቃሚዎች (Affiliate-link entry)

### **M01 / ተጠቃሚው ትክክለኛ የሪፈራል ሊንክ ሲከፍት**
> እንኳን ወደ **M_S Trading** በደህና መጡ!
>
> **Trading Masterclass**
>
> የመመዝገቢያ ክፍያዎ **3,000 ETB** ነው።

* **Buttons:** `አሁን ይመዝገቡ (Register Now)` · `ስለ ማስተርክላሱ (About the Masterclass)` · `ድጋፍ ያግኙ (Contact Support)`

---

## 02 / በቀጥታ የሚገቡ ተጠቃሚዎች (Direct entry)

### **M07 / M15 / M36 / ተጠቃሚው ያለ ሪፈራል ሊንክ ሲጀምር**
> እንኳን ወደ **M_S Trading** በደህና መጡ!
>
> **Trading Masterclass**
>
> ስለ ማስተርክላሳችን እንዴት ሰሙ?

* **Buttons:** `{Influencer 2 name}` · `M_S Trading`
* *(ማሳሰቢያ፦ በዚህ ደረጃ ምንም አይነት ዋጋ፣ ቅናሽ ወይም ማስጠንቀቂያ አይታይም። ሁለቱም አዝራሮች እኩል ገጽታ ሊኖራቸው ይገባል።)*

---

## 03 / ምንጭን መለየት እና ምዝገባ (Attribution and registration)

### **M08 / M16 / M40 / የጥያቄው መልስ ሲነካ የሚታይ አጭር መልዕክት (Callback acknowledgment)**
> እናመሰግናለን!

### **M09 / Influencer 2 ሲመረጥ**
> የመመዝገቢያ ክፍያዎ **3,000 ETB** ነው።

* **Buttons:** `አሁን ይመዝገቡ (Register Now)` · `ስለ ማስተርክላሱ (About the Masterclass)`

### **M17 / M41 / M_S Trading ሲመረጥ**
> የመመዝገቢያ ክፍያዎ **3,300 ETB** ነው።

* **Buttons:** `አሁን ይመዝገቡ (Register Now)` · `ስለ ማስተርክላሱ (About the Masterclass)`

### **M02 / M10 / M18 / M44 / ምዝገባው ሲሳካ**
> ምዝገባዎ ተጠናቋል።
>
> የምዝገባ መለያ ቁጥር (Enrollment ID)፦ **`{masked_enrollment_id}`**
>
> የመመዝገቢያ ክፍያ፦ **`{fee}` ETB**
>
> ምዝገባዎ የክፍያ ማረጋገጫ እየጠበቀ ነው።

* **Buttons:** `የክፍያ መረጃ (Payment Information)` · `ደረሰኝ ያስገቡ (Submit Receipt)` · `ድጋፍ ያግኙ (Contact Support)`

### **N01 / የክፍያ መረጃ ሲጠየቅ (አዲስ)**
> `{approved_payment_information}`
>
> ሚስጥር ቁጥርዎን (PIN)፣ የይለፍ ቃልዎን (Password) ወይም የአንድ ጊዜ የማረጋገጫ ኮድዎን (OTP) ለማንም አያጋሩ።

* **Buttons:** `ደረሰኝ ያስገቡ (Submit Receipt)` · `ድጋፍ ያግኙ (Contact Support)`

### **M35 / ጥያቄውን ሳይመልሱ ለመመዝገብ ሲሞከር**
> ከመመዝገብዎ በፊት፣ ስለ ማስተርክላሳችን እንዴት ሰሙ?

* **Buttons:** `{Influencer 2 name}` · `M_S Trading`

---

## 04 / ደረሰኝ ማስገባት (Receipt submission)

### **M03 / M11 / M19 / M45 / ተጠቃሚው ደረሰኝ ማስገቢያውን ሲከፍት**
> ክፍያ የፈጸሙት በየትኛው አገልግሎት ነው?

* **Buttons:** `CBE` · `telebirr` · `ሰርዝ (Cancel)`

### **N02 / የክፍያ አገልግሎት ሲመረጥ (አዲስ)**
> እባክዎ የክፍያ ደረሰኝዎን ስክሪንሾት (Screenshot) ወይም PDF ይላኩ። ከፈለጉም የግብይት መለያ ቁጥሩን (Transaction Reference) በጽሁፍ ማስገባት ይችላሉ።
>
> የክፍያ መረጃውን ለማውጣት ደረሰኝዎ በሲስተም ይነበባል። እባክዎ ተዛማጅነት የሌላቸውን ሰነዶች ወይም ሚስጥራዊ ኮዶችን አይላኩ።

* **Buttons:** `መለያ ቁጥር በጽሁፍ አስገባ (Enter Reference Manually)` · `ሰርዝ (Cancel)`

### **M46 / ደረሰኝ ሲደርስ (የቀድሞውን እምቢታ የሚተካ)**
> ደረሰኝዎ ደርሶናል። የክፍያ ዝርዝሮቹን እያነበብን ነው።

### **N03 / ደረሰኙ በትክክል ሲነበብ (አዲስ)**
> እባክዎ ያገኘናቸውን ዝርዝሮች ያረጋግጡ፦
>
> የክፍያ አገልግሎት፦ **`{provider}`**
>
> የግብይት መለያ ቁጥር፦ **`{reference}`**
>
> የገንዘብ መጠን፦ **`{principal_amount}` ETB**
>
> `{other_available_permitted_fields}`
>
> እነዚህ መረጃዎች ትክክል ናቸው?

* **Buttons:** `አረጋግጥ (Confirm)` · `መረጃ አስተካክል (Edit Details)` · `ሌላ ደረሰኝ ላክ (Send Another Receipt)`

### **N04 / መረጃ ማስተካከል ሲጠየቅ (አዲስ)**
> የትኛውን መረጃ ማስተካከል ይፈልጋሉ?

* **Buttons:** `የግብይት መለያ ቁጥር (Transaction Reference)` · `የገንዘብ መጠን (Amount)` · `ሌላ ደረሰኝ ላክ (Send Another Receipt)` · `ሰርዝ (Cancel)`

### **M04 / M20 / የ CBE መለያ ቁጥር በጽሁፍ ሲገባ**
> በ CBE ደረሰኝዎ ላይ ያለውን የግብይት መለያ ቁጥር (Transaction Reference) ያስገቡ። በ **FT** የሚጀምር ነው።

### **M12 / የ telebirr መለያ ቁጥር በጽሁፍ ሲገባ**
> በ telebirr ደረሰኝዎ ወይም በክፍያ SMS መልዕክትዎ ላይ ያለውን የግብይት ቁጥር (Transaction Number) ያስገቡ።

### **M05 / M13 / M21 / የከፋይ መለያ ቁጥር ሲጠየቅ**
> ክፍያ የፈጸሙበትን የባንክ ሂሳብ ወይም የስልክ ቁጥር **የመጨረሻ አራት አሃዞች** ያስገቡ።

---

## 05 / ማረጋገጫ እና መግቢያ ፍቃድ (Verification and access)

### **M06 / M14 / M22 / የክፍያ መረጃው በተሳካ ሁኔታ ሲላክ**
> የክፍያ ዝርዝርዎ ደርሶናል።
>
> የተላከ የገንዘብ መጠን፦ **`{claim_amount}` ETB**
>
> የግብይት መለያ ቁጥር፦ **`{masked_reference}`**
>
> ክፍያዎ እየተረጋገጠ ነው። ማረጋገጫው እንደተጠናቀቀ እናሳውቅዎታለን።

* **Buttons:** `ሁኔታውን ይመልከቱ (Check Status)` · `ድጋፍ ያግኙ (Contact Support)`

### **M23 / ሁኔታ፦ በባለሙያ እየተረጋገጠ ነው (Manual review)**
> ክፍያዎ በመረጋገጥ ላይ ነው። ማረጋገጫው እንደተጠናቀቀ እናሳውቅዎታለን።

* **Buttons:** `ሁኔታውን ይመልከቱ (Check Status)` · `ድጋፍ ያግኙ (Contact Support)`

### **N05 / ሁኔታ፦ የባንክ ማረጋገጫ በመጠባበቅ ላይ (አዲስ)**
> የክፍያ ዝርዝርዎ ደርሶናል፤ ግብይቱን ለማረጋገጥ እየጠበቅን ነው።

* **Buttons:** `ሁኔታውን ይመልከቱ (Check Status)` · `ድጋፍ ያግኙ (Contact Support)`

### **M30 / M31 / M32 / ክፍያ እና ምዝገባ ሲረጋገጥ**
> ክፍያዎ ተረጋግጧል። እንኳን ወደ **M_S Trading Masterclass** በደህና መጡ!
>
> የግል መጋበዣ ሊንክዎን ይክፈቱና **Request to join** የሚለውን ይምረጡ።
>
> መጋበዣዎ **`{expiry_date_time_EAT}`** (በአዲስ አበባ ሰዓት አቆጣጠር) ላይ ጊዜው ያበቃል።

* **Buttons:** `ማስተርክላሱን ይቀላቀሉ (Join Masterclass)` `{personal_invite_url}` · `ድጋፍ ያግኙ (Contact Support)`

### **M33 / ቀድሞ የገባ ተማሪ ተመልሶ ሲመጣ**
> እንኳን በድጋሚ በደህና መጡ! ምዝገባዎ ተረጋግጧል፤ የማስተርክላሱ ማህበረሰብ አባልም ሆነዋል።

* **Buttons:** `የእኔ ምዝገባ (My Enrollment)` · `እገዛ (Help)` · `ድጋፍ ያግኙ (Contact Support)`

### **N06 / የመጋበዣ ሊንክ ጊዜው ሲያልፍ (አዲስ)**
> የቀድሞ መጋበዣዎ ጊዜው አልፎበታል። አዲስ መጋበዣ መጠየቅ ይችላሉ።

* **Buttons:** `አዲስ መጋበዣ ያግኙ (Get New Invitation)` · `ድጋፍ ያግኙ (Contact Support)`

### **N07 / የክፍያ ጥያቄው ውድቅ ሲደረግ (አዲስ)**
> የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ደረሰኝዎን በድጋሚ በመፈተሽ ትክክለኛውን መረጃ ያስገቡ ወይም የድጋፍ ክፍላችንን ያግኙ።

* **Buttons:** `ደረሰኝ በድጋሚ ያስገቡ (Submit Receipt Again)` · `ድጋፍ ያግኙ (Contact Support)`

---

## 06 / ልዩ ሁኔታዎች እና ስህተቶችን ማስተካከያ (Exceptions and recovery)

### **M34 / የተሳሳተ የሪፈራል ሊንክ**
> እንኳን ወደ **M_S Trading** በደህና መጡ!
>
> **Trading Masterclass**
>
> ያንን ሊንክ መለየት አልቻልንም። ስለ ማስተርክላሳችን እንዴት ሰሙ?

* **Buttons:** `{Influencer 2 name}` · `M_S Trading`

### **M37 / የማይሰራ አዝራር ሲነካ**
> ይህ አማራጭ ከአሁን በኋላ አይገኝም። እባክዎ ወደ ዋናው ማውጫ ይመለሱ።

* **Buttons:** `ዋና ማውጫ (Main Menu)`

### **M38 / M39 / ጊዜው ያለፈበት ወይም ቀድሞ የተመለሰ ጥያቄ**
> ይህ ጥያቄ ከአሁን በኋላ አይሰራም። ለመቀጠል እባክዎ ወደ ዋናው ማውጫ ይመለሱ።

* **Buttons:** `ዋና ማውጫ (Main Menu)`

### **M42 / M43 / መልሱ ቀድሞ ተመዝግቦ ከነበረ**
> መልስዎን አስቀድመን ተቀብለናል። እገዛ ከፈለጉ እባክዎ የድጋፍ ክፍላችንን ያግኙ።

* **Buttons:** `ቀጥል (Continue)` · `ድጋፍ ያግኙ (Contact Support)`

### **M47 / ተጠቃሚው የጀመረውን ሂደት ሲሰርዝ**
> የአሁኑ ሂደት ተሰርዟል። ዝግጁ ሲሆኑ መቀጠል ይችላሉ።

* **Buttons:** `ሁኔታውን ይመልከቱ (Check Status)` · `ዋና ማውጫ (Main Menu)`

### **N08 / ደረሰኙ መነበብ ሳይችል ሲቀር (አዲስ)**
> ሁሉንም የክፍያ ዝርዝሮች ማንበብ አልቻልንም። እባክዎ ይበልጥ ግልጽ የሆነ ደረሰኝ ይላኩ ወይም ዝርዝሮቹን በጽሁፍ ያስገቡ።

* **Buttons:** `ሌላ ደረሰኝ ላክ (Send Another Receipt)` · `መለያ ቁጥር በጽሁፍ አስገባ (Enter Reference Manually)`

### **N09 / የተሳሳተ የግብይት መለያ ቁጥር (አዲስ)**
> እባክዎ በደረሰኝዎ ላይ ያለውን የግብይት መለያ ቁጥር በድጋሚ ያረጋግጡና እንደገና ይሞክሩ።

* **Buttons:** `እንደገና ሞክር (Try Again)` · `ድጋፍ ያግኙ (Contact Support)`

### **N10 / የተሳሳተ የከፋይ መለያ ቁጥር (አዲስ)**
> እባክዎ በትክክል አራት አሃዞችን ብቻ ያስገቡ።

* **Buttons:** `እንደገና ሞክር (Try Again)` · `ሰርዝ (Cancel)`

### **N11 / የማይደገፍ፣ በጣም ትልቅ ወይም በፓስዎርድ የተቆለፈ ፋይል (አዲስ)**
> ይህን ፋይል መክፈት አልቻልንም። እባክዎ የሚደገፍ ምስል (Image) ወይም ያልተቆለፈ PDF በተፈቀደው የፋይል መጠን ውስጥ ይላኩ፣ አለበለዚያ መለያ ቁጥሩን በጽሁፍ ያስገቡ።

* **Buttons:** `ሌላ ደረሰኝ ላክ (Send Another Receipt)` · `መለያ ቁጥር በጽሁፍ አስገባ (Enter Reference Manually)`

### **N12 / ጊዜያዊ የደረሰኝ ማንበብ ችግር (አዲስ)**
> ደረሰኝ የማንበብ አገልግሎት ለጊዜው አይሰራም። እባክዎ እንደገና ይሞክሩ ወይም ዝርዝሮቹን በጽሁፍ ያስገቡ።

* **Buttons:** `እንደገና ሞክር (Try Again)` · `መለያ ቁጥር በጽሁፍ አስገባ (Enter Reference Manually)`

---

## 07 / እገዛ እና ተጨማሪ መረጃዎች (Help and additional info)

### **M48 / ተጠቃሚው እገዛ ሲጠይቅ**
> እንዴት ልንረዳዎ እንችላለን?
>
> ከታች ያሉትን አማራጮች በመጠቀም ለማስተርክላሱ ይመዝገቡ፣ ደረሰኝዎን ያስገቡ፣ የምዝገባዎን ሁኔታ ይመልከቱ ወይም እገዛ ይጠይቁ።

* **Buttons:** `አሁን ይመዝገቡ (Register Now)` · `ደረሰኝ ያስገቡ (Submit Receipt)` · `ሁኔታውን ይመልከቱ (Check Status)` · `የማህበረሰብ መግቢያ (Community Access)` · `ድጋፍ ያግኙ (Contact Support)`

### **N13 / ስለ ማስተርክላሱ መረጃ (አዲስ)**
> **`{approved_masterclass_title}`**
>
> `{approved_course_description}`

* **Buttons:** `አሁን ይመዝገቡ (Register Now)` · `ዋና ማውጫ (Main Menu)`

### **N14 / ድጋፍ (አዲስ)**
> እገዛ ለማግኘት እባክዎ M_S Tradingን በ **`{approved_support_contact}`** በኩል ያግኙ።
>
> የይለፍ ቃሎችን (Passwords)፣ ሚስጥር ቁጥሮችን (PINs) ወይም የአንድ ጊዜ ኮዶችን (OTPs) ለማንም አያጋሩ።

* **Buttons:** `ዋና ማውጫ (Main Menu)`

---

### የአስተዳዳሪ (Admin) መልዕክቶች ማስታወሻ
* `M24` እስከ `M29` ያሉት የአስተዳዳሪ (Admin) ማረጋገጫ መልዕክቶች በእንግሊዝኛ ቋንቋ እና በነባር የሲስተም መለያዎቻቸው እንደተጠበቁ ይቆያሉ፤ ለደንበኞችም አይታዩም።