package et.masterclass.receiver

import et.masterclass.receiver.parser.SyntheticTemplates
import et.masterclass.receiver.parser.Template

/** Local/emulator testing only. Events from this flavor are flagged synthetic=true. */
val ACTIVE_TEMPLATES: List<Template> = SyntheticTemplates.ALL
