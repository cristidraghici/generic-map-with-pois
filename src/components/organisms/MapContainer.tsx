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

const AutoSpiderfyOnMaxZoom = ({
  clusterGroupRef,
  records,
}: AutoSpiderfyOnMaxZoomProps) => {
  const map = useLeafletMap()
  const shouldAutoSpiderfyRef = useRef(false)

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

  useEffect(() => {
    const clusterGroup = clusterGroupRef.current
    if (!clusterGroup) return

    const handleAnimationEnd = () => {
      if (map.getZoom() >= map.getMaxZoom()) {
        shouldAutoSpiderfyRef.current = true
        spiderfyClosestVisibleCluster()
      } else {
        shouldAutoSpiderfyRef.current = false
      }
    }

    const handleZoomEnd = () => {
      if (map.getZoom() < map.getMaxZoom()) {
        shouldAutoSpiderfyRef.current = false
      }
    }

    const handleMapClick = () => {
      shouldAutoSpiderfyRef.current = false
    }

    clusterGroup.on('animationend', handleAnimationEnd)
    map.on('zoomend', handleZoomEnd)
    map.on('click', handleMapClick)

    return () => {
      clusterGroup.off('animationend', handleAnimationEnd)
      map.off('zoomend', handleZoomEnd)
      map.off('click', handleMapClick)
    }
  }, [clusterGroupRef, map, spiderfyClosestVisibleCluster])

  // Re-spiderfy after visibleRecords updates settle at max zoom (layer add/remove unspiderfies in leaflet.markercluster)
  useEffect(() => {
    if (
      records.length > 0 &&
      shouldAutoSpiderfyRef.current &&
      map.getZoom() >= map.getMaxZoom()
    ) {
      spiderfyClosestVisibleCluster()
    }
  }, [records, map, spiderfyClosestVisibleCluster])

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
