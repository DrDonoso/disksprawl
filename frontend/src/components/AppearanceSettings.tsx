import { useId } from 'react'
import { Label, Radio, RadioGroup, Text, ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import { useI18n } from '../i18n'
import { PALETTES, sizeColor } from '../lib/colors'
import { squarify } from '../lib/squarify'
import { THEME_PREFERENCES, isPalette, isThemePreference, setPalette, setThemePreference, useAppearance } from '../lib/theme'
import { Icon } from './Icon'
import { THEME_ICONS } from './Preferences'
import { Notice } from './ui'
import styles from './AppearanceSettings.module.css'

// Show the same example folders in every preview, even before the first scan.
const PREVIEW = squarify([
  { item: 'Series', value: 48 },
  { item: 'Movies', value: 30 },
  { item: 'Music', value: 9 },
  { item: 'Kids', value: 7 },
  { item: 'Concerts', value: 6 },
], 0, 0, 160, 92)

export function AppearanceSettings() {
  const { t } = useI18n()
  const { preference, theme, palette, themeSaved, paletteSaved } = useAppearance()
  const modeLabel = useId()
  return <div className={styles.appearance}>
    <div className={styles.mode}>
      <h3 id={modeLabel} className={styles.label}>{t('appearance.mode')}</h3>
      <ToggleButtonGroup aria-labelledby={modeLabel} selectionMode="single" disallowEmptySelection
        selectedKeys={[preference]} className="segmented" onSelectionChange={keys => {
          const [mode] = keys
          if (isThemePreference(mode)) setThemePreference(mode)
        }}>
        {THEME_PREFERENCES.map(id => <ToggleButton key={id} id={id}>
          <Icon name={THEME_ICONS[id]} size={17} />{t(`shell.themes.${id}`)}
        </ToggleButton>)}
      </ToggleButtonGroup>
    </div>
    <RadioGroup value={palette} onChange={value => { if (isPalette(value)) setPalette(value) }} className={styles.palettes}>
      <Label className={styles.label}>{t('appearance.palette')}</Label>
      <Text slot="description" className="muted small">{t('appearance.preview')}</Text>
      <div className={styles.options}>
        {PALETTES.map(id => <Radio key={id} value={id} className={styles.option}>
          <svg className={styles.preview} viewBox="0 0 160 92" aria-hidden="true" focusable="false">
            {PREVIEW.map(tile => <rect key={tile.item} x={tile.x} y={tile.y} width={tile.w} height={tile.h}
              rx={6} fill={sizeColor(tile.item, theme, id)} />)}
          </svg>
          <span className={styles.caption}>
            {t(`appearance.palettes.${id}`)}
            {id === palette && <Icon name="check" size={20} />}
          </span>
        </Radio>)}
      </div>
    </RadioGroup>
    {themeSaved && paletteSaved
      ? <p className="muted small">{t('appearance.local')}</p>
      : <Notice error>{t('appearance.notSaved')}</Notice>}
  </div>
}
