import { usePrinter } from '../../state/printer'
import { onMpc } from './heaters'

/** The tag beside a heater's name while Klipper runs it on model predictive control. */
export function MpcBadge({ obj }: { obj: string }) {
  const mpc = usePrinter((s) => onMpc(s.settings, obj))
  return mpc ? <span className="chip chip-xs">MPC</span> : null // i18n-ignore: the control's name
}
