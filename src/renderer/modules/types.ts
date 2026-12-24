import type { ComponentType } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { ModuleId } from '@shared/types'
import type { Permission } from '@shared/permissions'
/** One screen in the side bar. To add a feature: make a folder, export one of these, list it in index.ts. */
export interface ScreenModule { id: ModuleId; label: [en: string, fr: string]; icon: LucideIcon; needs?: Permission; Screen: ComponentType }
