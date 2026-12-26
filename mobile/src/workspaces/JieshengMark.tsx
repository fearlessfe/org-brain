import Svg, { Path } from 'react-native-svg'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export function JieshengMark({ size }: { size: number }) {
  const colors = useMobileColors()
  return (
    <Svg width={size} height={size} viewBox="0 0 80 80">
      <Path
        d="M28 20V16a12 12 0 0 1 24 0v28M60 28h4a12 12 0 0 1 0 24H36M52 60v4a12 12 0 0 1-24 0V36M20 52h-4a12 12 0 0 1 0-24h28"
        transform="rotate(45 40 40)"
        fill="none"
        stroke={colors.textPrimary}
        strokeLinecap="round"
        strokeWidth={6}
      />
    </Svg>
  )
}
