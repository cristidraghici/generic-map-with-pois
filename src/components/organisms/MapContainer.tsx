import L from 'leaflet'
import { RefObject, useCallback, useEffect, useMemo, useRef } from 'react'
import {
  MapContainer as LeafletMapContainer,
  TileLayer,
  useMap as useLeafletMap,
} from 'react-leaflet'
import MarkerClusterGroup from 'react-leaflet-cluster'
import MarkerElement from '@/components/molecules/MarkerElement'
import { MAP_CONFIG, MAP_TILE_LAYER, MARKER_COLORS } from '@/constants'
import { Config, CustomRecord } from '@/types'
import createSvgIcon from '@/utils/icons/createSvgIcon'
import { getOptimalClusterRadius } from '@/utils/performance'
import 'leaflet/dist/leaflet.css'

// Fix for github pages not showing the icon
L.Marker.prototype.options.icon = createSvgIcon()

interface SpiderfiableCluster extends L.Marker {
  spiderfy: () => void
}

interface MarkerClusterGroupInstance extends L.FeatureGroup {
  getVisibleParent: (layer: L.Marker) => L.Marker | SpiderfiableCluster | null
}

const isSpiderfiableCluster = (
  layer: L.Marker | SpiderfiableCluster | null,
): layer is SpiderfiableCluster =>
  layer !== null && 'spiderfy' in layer && typeof layer.spiderfy === 'function'

type AutoSpiderfyOnMaxZoomProps = {
  clusterGroupRef: RefObject<MarkerClusterGroupInstance | null>
  records: CustomRecord[]
}

// Wait slightly longer than useMap's 100ms bounds debounce so visibleRecords updates
// settle before spiderfying (avoids spiderfy -> removeLayer unspiderfy -> spiderfy flicker)
const BOUNDS_SETTLE_MS = 150

const AutoSpiderfyOnMaxZoom = ({
  clusterGroupRef,
  records,
}: AutoSpiderfyOnMaxZoomProps) => {
  const map = useLeafletMap()
  const pendingAutoSpiderfyRef = useRef(false)
  const isZoomAnimatingRef = useRef(false)
  const zoomEndTimeRef = useRef<number | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const spiderfyClosestVisibleCluster = useCallback(() => {
    const clusterGroup = clusterGroupRef.current
    if (!clusterGroup || map.getZoom() < map.getMaxZoom()) return

    const bounds = map.getBounds()
    const center = map.getCenter()
    const seen = new Set<SpiderfiableCluster>()
    let closestCluster: SpiderfiableCluster | null = null
    let minDistance = Number.POSITIVE_INFINITY

    clusterGroup.eachLayer((layer) => {
      if (!(layer instanceof L.Marker)) return

      const parent = clusterGroup.getVisibleParent(layer)
      if (!isSpiderfiableCluster(parent) || seen.has(parent)) return
      seen.add(parent)

      const latLng = parent.getLatLng()
      if (!bounds.contains(latLng)) return

      const distance = center.distanceTo(latLng)
      if (distance < minDistance) {
        minDistance = distance
        closestCluster = parent
      }
    })

    if (closestCluster) {
      ;(closestCluster as SpiderfiableCluster).spiderfy()
    }
  }, [clusterGroupRef, map])

  const spiderfyOnce = useCallback(() => {
    clearPendingTimer()
    pendingAutoSpiderfyRef.current = false
    spiderfyClosestVisibleCluster()
  }, [clearPendingTimer, spiderfyClosestVisibleCluster])

  useEffect(() => {
    const clusterGroup = clusterGroupRef.current
    if (!clusterGroup) return

    const handleZoomStart = () => {
      clearPendingTimer()
      isZoomAnimatingRef.current = true
      pendingAutoSpiderfyRef.current = false
      zoomEndTimeRef.current = null
    }

    const handleZoomEnd = () => {
      if (zoomEndTimeRef.current === null) {
        zoomEndTimeRef.current = Date.now()
      }

      if (map.getZoom() < map.getMaxZoom()) {
        clearPendingTimer()
        pendingAutoSpiderfyRef.current = false
      }
    }

    const handleAnimationEnd = () => {
      // leaflet.markercluster also fires 'animationend' after spiderfy/unspiderfy;
      // only react to animations triggered by an actual zoom transition
      if (!isZoomAnimatingRef.current) return
      isZoomAnimatingRef.current = false

      if (map.getZoom() >= map.getMaxZoom()) {
        if (zoomEndTimeRef.current === null) {
          zoomEndTimeRef.current = Date.now()
        }

        pendingAutoSpiderfyRef.current = true
        const elapsed = Date.now() - zoomEndTimeRef.current
        const remainingMs = Math.max(0, BOUNDS_SETTLE_MS - elapsed)

        clearPendingTimer()
        if (remainingMs === 0) {
          spiderfyOnce()
        } else {
          timerRef.current = setTimeout(spiderfyOnce, remainingMs)
        }
      } else {
        clearPendingTimer()
        pendingAutoSpiderfyRef.current = false
      }
    }

    const handleMapClick = () => {
      clearPendingTimer()
      pendingAutoSpiderfyRef.current = false
    }

    clusterGroup.on('animationend', handleAnimationEnd)
    map.on('zoomstart', handleZoomStart)
    map.on('zoomend', handleZoomEnd)
    map.on('click', handleMapClick)

    return () => {
      clearPendingTimer()
      clusterGroup.off('animationend', handleAnimationEnd)
      map.off('zoomstart', handleZoomStart)
      map.off('zoomend', handleZoomEnd)
      map.off('click', handleMapClick)
    }
  }, [clusterGroupRef, map, clearPendingTimer, spiderfyOnce])

  // Spiderfy immediately once debounced visibleRecords updates commit at max zoom
  useEffect(() => {
    if (
      records.length > 0 &&
      pendingAutoSpiderfyRef.current &&
      !isZoomAnimatingRef.current &&
      map.getZoom() >= map.getMaxZoom()
    ) {
      spiderfyOnce()
    }
  }, [records, map, spiderfyOnce])

  return null
}

type MapContainerProps = {
  setMap: React.Dispatch<React.SetStateAction<L.Map | null>>
  records: CustomRecord[]
  onRecordSelect: (_record: CustomRecord) => void
  icon: Config['typeOfIcon']
}

const MapContainer = ({
  setMap,
  onRecordSelect,
  icon,
  records,
}: MapContainerProps) => {
  const clusterGroupRef = useRef<MarkerClusterGroupInstance | null>(null)

  const clusterOptions = useMemo(
    () => ({
      chunkedLoading: true,
      chunkInterval: 200,
      chunkDelay: 50,
      maxClusterRadius: getOptimalClusterRadius(records.length),
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      removeOutsideVisibleBounds: true,
      animate: records.length < 500, // Disable animation for very large datasets
    }),
    [records.length],
  )

  return (
    <LeafletMapContainer
      ref={setMap}
      center={MAP_CONFIG.CENTER}
      zoom={MAP_CONFIG.ZOOM}
      style={{ height: '100%', width: '100%' }}
      zoomControl={false}
      attributionControl={true}
      preferCanvas={true}
    >
      <TileLayer {...MAP_TILE_LAYER} />

      <MarkerClusterGroup ref={clusterGroupRef as never} {...clusterOptions}>
        {records.map((record) => {
          const resolvedIcon =
            icon === 'text' && (!record.title || record.title.length === 0)
              ? 'default'
              : icon
          const resolvedColor =
            record.color ||
            (Array.isArray(record.description)
              ? MARKER_COLORS.green
              : MARKER_COLORS.blue)

          return (
            <MarkerElement
              key={record.id}
              record={record}
              onSelect={onRecordSelect}
              color={resolvedColor}
              icon={resolvedIcon}
              showTooltip
            />
          )
        })}
      </MarkerClusterGroup>

      <AutoSpiderfyOnMaxZoom
        clusterGroupRef={clusterGroupRef}
        records={records}
      />
    </LeafletMapContainer>
  )
}

export default MapContainer
