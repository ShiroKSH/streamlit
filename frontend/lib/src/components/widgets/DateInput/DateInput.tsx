/**
 * Copyright (c) Streamlit Inc. (2018-2022) Snowflake Inc. (2022-2026)
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  memo,
  ReactElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"

import { CalendarDate } from "@internationalized/date"

import { DateInput as DateInputProto } from "@streamlit/protobuf"

import IsSidebarContext from "~lib/components/core/IsSidebarContext"
import { LibConfigContext } from "~lib/components/core/LibConfigContext"
import { WidgetLabel } from "~lib/components/widgets/BaseWidget/WidgetLabel"
import { WidgetLabelHelpIcon } from "~lib/components/widgets/BaseWidget/WidgetLabelHelpIcon"
import {
  useBasicWidgetState,
  ValueWithSource,
} from "~lib/hooks/useBasicWidgetState"
import { labelVisibilityProtoValueToEnum } from "~lib/util/utils"
import { WidgetStateManager } from "~lib/WidgetStateManager"

import {
  calendarDateToIso,
  createDateErrorMessage,
  DateValidationErrorType,
  formatCalendarDate,
  getInitialFocusedDate,
  getMaxDate as getMaxCalendarDate,
  getMinDate,
  isOlderThanTwoYears,
  isoToCalendarDate,
  validateDate,
} from "./dateInputUtils"
import RangeDateInput from "./RangeDateInput"
import SingleDateInput from "./SingleDateInput"
import { useFirstDayOfWeek } from "./useFirstDayOfWeek"

export interface Props {
  disabled: boolean
  element: DateInputProto
  widgetMgr: WidgetStateManager
  fragmentId?: string
}

function DateInput({
  disabled,
  element,
  widgetMgr,
  fragmentId,
}: Props): ReactElement {
  const isInSidebar = useContext(IsSidebarContext)
  const [isEmpty, setIsEmpty] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const resetError = useCallback(() => {
    setError(null)
  }, [])

  const handleFormCleared = useCallback(() => {
    resetError()
    setIsEmpty(false)
  }, [resetError])

  /**
   * An array with start and end date specified by the user via the UI. If the user
   * didn't touch this widget's UI, the default value is used. End date is optional.
   *
   * Canonical state is the ISO 8601 wire format directly (`string[]`), not
   * `Date[]` — this is what `WidgetStateManager` already stores, and what
   * `SingleDateInput`/`RangeDateInput`'s `CalendarDate`-based values convert
   * to/from cleanly via `dateInputUtils.ts`, with no `moment`/`date-fns`
   * round-trip needed.
   */
  const queryParamBinding = element.queryParamKey
    ? {
        paramKey: element.queryParamKey,
        valueType: "string_array_value" as const,
        clearable: element.default.length === 0,
        urlFormat: element.isRange ? ("repeated" as const) : undefined,
      }
    : undefined

  const [value, setValueWithSource] = useBasicWidgetState<
    string[],
    DateInputProto
  >({
    getStateFromWidgetMgr,
    getDefaultStateFromProto,
    getCurrStateFromProto,
    updateWidgetMgrState,
    element,
    widgetMgr,
    fragmentId,
    queryParamBinding,
    formClearBehavior: "resetValueAndRunCallback",
    onFormCleared: handleFormCleared,
  })

  const { locale } = useContext(LibConfigContext)
  const firstDayOfWeek = useFirstDayOfWeek(locale)

  const minDateCalendar = useMemo(() => getMinDate(element), [element])
  const maxDateCalendar = useMemo(() => getMaxCalendarDate(element), [element])

  // Lifted here so both SingleDateInput and RangeDateInput share the same
  // visible-month. Seeded with a concrete date so it stays controlled for
  // the component's entire lifetime (see getInitialFocusedDate).
  const [focusedValue, setFocusedValue] = useState<CalendarDate>(() =>
    getInitialFocusedDate(value, minDateCalendar)
  )

  const enableQuickSelect = useMemo(() => {
    if (!element.isRange) {
      return false
    }

    // Since quick select allows to select ranges up to the past 2 years,
    // we should only enable it if the min date is older than 2 years ago.
    return isOlderThanTwoYears(minDateCalendar)
  }, [element.isRange, minDateCalendar])

  const clearable = element.default.length === 0 && !disabled

  // Date strings used for error messages — computed via dateInputUtils'
  // CalendarDate-based formatter (matching element.format's Y/M/D order)
  // rather than date-fns/moment, so DateInput.tsx has no such dependency.
  const minDateString = useMemo(
    () => formatCalendarDate(minDateCalendar, element.format),
    [minDateCalendar, element.format]
  )

  const maxDateString = useMemo(
    () =>
      maxDateCalendar
        ? formatCalendarDate(maxDateCalendar, element.format)
        : "",
    [maxDateCalendar, element.format]
  )

  const buildErrorMessage = useCallback(
    (errorType: DateValidationErrorType): string | null =>
      createDateErrorMessage(
        errorType,
        element.isRange,
        minDateString,
        maxDateString
      ),
    [element.isRange, minDateString, maxDateString]
  )

  // Single mode's change handler (fed by SingleDateInput's CalendarDate).
  const handleSingleChange = useCallback(
    (date: CalendarDate | null): void => {
      resetError()

      if (!date) {
        setValueWithSource({ value: [], fromUi: true })
        setIsEmpty(true)
        return
      }

      const errorType = validateDate(date, minDateCalendar, maxDateCalendar)
      if (errorType) {
        setError(buildErrorMessage(errorType))
      }
      setValueWithSource({ value: [calendarDateToIso(date)], fromUi: true })
      setIsEmpty(false)
    },
    [
      buildErrorMessage,
      maxDateCalendar,
      minDateCalendar,
      resetError,
      setError,
      setValueWithSource,
    ]
  )

  // Range mode's change handler (fed by RangeDateInput's CalendarDate[],
  // 0-2 elements — see RangeDateInput's onChange contract docstring).
  // Validates each date independently, mirroring the original BaseWeb
  // handler's per-date loop.
  const handleRangeChange = useCallback(
    (dates: CalendarDate[]): void => {
      resetError()

      if (dates.length === 0) {
        setValueWithSource({ value: [], fromUi: true })
        setIsEmpty(true)
        return
      }

      let errorType: DateValidationErrorType = null
      const newIsoDates: string[] = []
      dates.forEach(d => {
        const err = validateDate(d, minDateCalendar, maxDateCalendar)
        if (err) errorType = err
        newIsoDates.push(calendarDateToIso(d))
      })

      if (errorType) {
        setError(buildErrorMessage(errorType))
      }
      setValueWithSource({ value: newIsoDates, fromUi: true })
      setIsEmpty(false)
    },
    [
      buildErrorMessage,
      maxDateCalendar,
      minDateCalendar,
      resetError,
      setError,
      setValueWithSource,
    ]
  )

  const handleClose = useCallback(
    (hasPlaceholderSegments?: boolean): void => {
      if (element.isRange) return
      if (!isEmpty && !hasPlaceholderSegments) {
        return
      }
      resetError()
      setValueWithSource({ value: element.default, fromUi: true })
      setIsEmpty(element.default.length === 0)
    },
    [element.isRange, isEmpty, element.default, setValueWithSource, resetError]
  )

  const singleValue = useMemo(
    () => isoToCalendarDate(value[0] ?? "") ?? null,
    [value]
  )
  const rangeStartValue = useMemo(
    () => isoToCalendarDate(value[0] ?? "") ?? null,
    [value]
  )
  const rangeEndValue = useMemo(
    () => isoToCalendarDate(value[1] ?? "") ?? null,
    [value]
  )

  // Keep the calendar's visible month in sync with `value` even when it
  // changes via direct segment editing rather than through the calendar
  // itself (prev/next, month/year pickers, or clicking a date all drive
  // `focusedValue` via `onFocusChange` already). Without this, e.g. typing
  // "02" into the month segment while the popover is open leaves the
  // calendar showing whatever month it last displayed instead of jumping
  // to February.
  useEffect(() => {
    if (!element.isRange && singleValue) {
      setFocusedValue(singleValue)
    }
  }, [element.isRange, singleValue])

  return (
    <div className="stDateInput" data-testid="stDateInput">
      <WidgetLabel
        label={element.label}
        disabled={disabled}
        labelVisibility={labelVisibilityProtoValueToEnum(
          element.labelVisibility?.value
        )}
      >
        {element.help && (
          <WidgetLabelHelpIcon content={element.help} label={element.label} />
        )}
      </WidgetLabel>
      {element.isRange ? (
        <RangeDateInput
          startValue={rangeStartValue}
          endValue={rangeEndValue}
          onChange={handleRangeChange}
          minDate={minDateCalendar}
          maxDate={maxDateCalendar}
          format={element.format}
          disabled={disabled}
          clearable={clearable}
          label={element.label}
          error={error}
          locale={locale}
          firstDayOfWeek={firstDayOfWeek}
          isInSidebar={isInSidebar}
          enableQuickSelect={enableQuickSelect}
          focusedValue={focusedValue}
          onFocusChange={setFocusedValue}
          onClose={handleClose}
        />
      ) : (
        <SingleDateInput
          value={singleValue}
          onChange={handleSingleChange}
          minDate={minDateCalendar}
          maxDate={maxDateCalendar}
          format={element.format}
          disabled={disabled}
          clearable={clearable}
          label={element.label}
          error={error}
          locale={locale}
          firstDayOfWeek={firstDayOfWeek}
          isInSidebar={isInSidebar}
          focusedValue={focusedValue}
          onFocusChange={setFocusedValue}
          onClose={handleClose}
        />
      )}
    </div>
  )
}

function getStateFromWidgetMgr(
  widgetMgr: WidgetStateManager,
  element: DateInputProto
): string[] | undefined {
  return widgetMgr.getStringArrayValue(element)
}

function getDefaultStateFromProto(element: DateInputProto): string[] {
  return element.default ?? []
}

function getCurrStateFromProto(element: DateInputProto): string[] {
  return element.value ?? []
}

function updateWidgetMgrState(
  element: DateInputProto,
  widgetMgr: WidgetStateManager,
  vws: ValueWithSource<string[]>,
  fragmentId: string | undefined
): void {
  const minDate = getMinDate(element)
  const maxDate = getMaxCalendarDate(element)

  // Check if date(s) outside of allowed min/max. Invalid values are never
  // written to WidgetStateManager — they still show an error tooltip (via
  // the local `error` state above) but must not reach the backend.
  const isValid = (vws.value || []).every(iso => {
    const calendarDate = isoToCalendarDate(iso)
    return !calendarDate || !validateDate(calendarDate, minDate, maxDate)
  })

  if (isValid) {
    widgetMgr.setStringArrayValue(
      element,
      vws.value,
      { fromUi: vws.fromUi },
      fragmentId
    )
  }
}

export default memo(DateInput)
