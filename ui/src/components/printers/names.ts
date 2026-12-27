import type { Named } from '../../state/peers-model'

/** What tells a printer apart beside its name: its model, unless that is its name, and its address. */
export const printerDetails = ({ name, model, address }: Pick<Named, 'name' | 'model' | 'address'>) => [model !== name && model, address].filter(Boolean).join(' · ')
