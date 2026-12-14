package et.masterclass.receiver

import et.masterclass.receiver.parser.DevelopmentTemplates
import et.masterclass.receiver.parser.SyntheticTemplates
import et.masterclass.receiver.parser.Template

/**
 * QA flavor (emulator and owner's physical test phone, local backend only). Every event from this flavor is flagged
 * synthetic=true, so the Worker refuses it outside ENVIRONMENT=local/test, whatever the template.
 *  - SyntheticTemplates.ALL: invented wording from the SYN-CBE / SYNTELEBIRR emulator senders.
 *  - SyntheticTemplates.PHONE_QA: the same SYNTHETIC wording texted from any phone (MC-INTEGRATION-007A).
 *  - DevelopmentTemplates.ALL: PROVISIONAL genuine CBE/telebirr incoming formats, unvalidated (D02/D03), so a real
 *    incoming notification on the test phone can be checked against them. Still excluded from the production flavor.
 */
val ACTIVE_TEMPLATES: List<Template> = SyntheticTemplates.ALL + SyntheticTemplates.PHONE_QA + DevelopmentTemplates.ALL
