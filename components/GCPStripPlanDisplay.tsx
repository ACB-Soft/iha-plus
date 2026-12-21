import React, { useEffect, useState, useMemo } from 'react';
import { MapContainer, TileLayer, Popup, Polygon, Marker, Polyline, useMap, useMapEvents, ZoomControl } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import * as turf from '@turf/turf';
import { KMLFeature } from './KMLUtils';
import GlobalFooter from './GlobalFooter';
import Header from './Header';
import { FlightConfig } from '../src/types/flight';
import { calculatePolygonArea, expandLineToPolygon, bufferSingleLine, bufferAndMergeLines, sanitizeLineCoords, splitLineByDistance, Point, calculateOptimumFlightAngle, generateStripFlightRoute, calculateLineBearing, calculateDJIPilot2Stats, formatDurationText } from './GeometryUtils';
import { generateFlightPlanPDF } from '../src/utils/pdfExport';

// Fix Leaflet icon issue
import icon from 'leaflet/dist/images/marker-icon.png';
import iconShadow from 'leaflet/dist/images/marker-shadow.png';

let DefaultIcon = L.icon({
    iconUrl: icon,
    shadowUrl: iconShadow,
    iconSize: [25, 41],
    iconAnchor: [12, 41]
});

L.Marker.prototype.options.icon = DefaultIcon;

interface YKNPoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

interface Props {
  projectName: string;
  features: KMLFeature[];
  config: FlightConfig;
  onBack: () => void;
}

const MapClickHandler: React.FC<{ onMapClick: (lat: number, lng: number) => void; active: boolean }> = ({ onMapClick, active }) => {
  useMapEvents({
    click(e) {
      if (active) {
        onMapClick(e.latlng.lat, e.latlng.lng);
      }
    },
  });
  return null;
};

const FitBounds: React.FC<{ features: KMLFeature[], subArea?: any }> = ({ features, subArea }) => {
  const map = useMap();
  
  useEffect(() => {
    if (features.length > 0) {
      const bounds = L.latLngBounds([]);
      features.forEach(f => {
        f.coordinates.forEach(c => {
          bounds.extend([c.lat, c.lng]);
        });
      });
      
      if (subArea && subArea.features) {
        subArea.features.forEach((f: any) => {
          f.coordinates.forEach((c: any) => {
            bounds.extend([c.lat, c.lng]);
          });
        });
      }

      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [50, 50] });
      }
    }
  }, [features, subArea, map]);
  
  return null;
};

const getCleanBaseName = (pName: string) => {
  return pName
    .replace(/\.(kml|kmz)$/i, '')
    .replace(/^(YKN_|UCUS_|TAHDIT_|Normal_|Strip_|YKN_Normal_|YKN_Strip_|Plan_)/gi, '')
    .trim();
};

const GCPStripPlanDisplay: React.FC<Props> = ({ projectName, features, config, onBack }) => {
  const [mapProvider, setMapProvider] = useState(() => localStorage.getItem('default_map_provider') || 'Google Satellite');
  const [points, setPoints] = useState<YKNPoint[]>([]);
  const [spineSegments, setSpineSegments] = useState<[number, number][][]>([]);
  const [spineMarkers, setSpineMarkers] = useState<YKNPoint[]>([]);
  const [isAddingPoint, setIsAddingPoint] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportType, setExportType] = useState<'flight_plan' | 'ykn_plan' | 'pdf_summary'>('ykn_plan');
  const [exportName, setExportName] = useState(`YKN_${getCleanBaseName(projectName)}`);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const allPoints = useMemo(() => {
    const pts: Point[] = [];
    features.forEach(f => {
      if (f.type === 'LineString' && config.stripBuffer && config.stripBuffer > 0) {
        const poly = expandLineToPolygon(f.coordinates, config.stripBuffer);
        poly.forEach(c => pts.push(c));
      } else {
        f.coordinates.forEach(c => pts.push({ lat: c.lat, lng: c.lng }));
      }
    });
    return pts;
  }, [features, config]);

  const optResult = useMemo(() => calculateOptimumFlightAngle(allPoints, config.overlapSide || 70, config.camera.sensorWidth, config.camera.focalLength, config.height || 120), [allPoints, config]);

  const stripFlightRoute = useMemo(() => {
    const lineFeatures = features.filter(f => f.type === 'LineString');
    if (lineFeatures.length === 0) return [];
    const pts: Point[] = [];
    lineFeatures.forEach(lf => {
      const linePts = lf.coordinates.map(c => ({ lat: c.lat, lng: c.lng }));
      const isSplit = typeof config.stripSplitDistance === 'number' && config.stripSplitDistance > 0;
      const splitSegs = isSplit ? splitLineByDistance(linePts, config.stripSplitDistance!, 20) : [linePts];
      splitSegs.forEach(seg => {
        const route = generateStripFlightRoute(
          seg,
          config.stripBuffer || 50,
          config.overlapSide || 70,
          config.overlapFront || 80,
          config.camera.sensorWidth,
          config.camera.focalLength,
          config.height || 120
        );
        route.forEach(r => pts.push(r));
      });
    });
    return pts;
  }, [features, config]);

  const displayOptResult = useMemo(() => {
    if (stripFlightRoute.length > 0) {
      const lineFeature = features.find(f => f.type === 'LineString');
      const lineCoords = lineFeature ? lineFeature.coordinates.map(c => ({ lat: c.lat, lng: c.lng })) : [];
      const angle = calculateLineBearing(lineCoords);
      const stats = calculateDJIPilot2Stats(
        stripFlightRoute,
        config.height || 120,
        config.camera.sensorWidth,
        config.camera.focalLength,
        config.camera.imageWidth,
        config.overlapFront || 80,
        10
      );
      return {
        angle,
        durationMinutes: stats.durationMinutes,
        durationText: stats.durationText
      };
    }
    return optResult;
  }, [stripFlightRoute, features, optResult, config]);

  const handleOpenExportModal = (type: 'flight_plan' | 'ykn_plan' | 'pdf_summary') => {
    const baseName = getCleanBaseName(projectName);
    setExportType(type);
    if (type === 'flight_plan') {
      setExportName(`UCUS_${baseName}`);
    } else if (type === 'pdf_summary') {
      setExportName(`RAPOR_${baseName}`);
    } else {
      setExportName(`YKN_${baseName}`);
    }
    setShowExportModal(true);
  };

  const stripBufferVal = config.stripBuffer || 50;
  const isStripSplit = typeof config.stripSplitDistance === 'number' && config.stripSplitDistance > 0;

  const lineFeaturesOnly = useMemo(
    () => features.filter(f => f.type === 'LineString'),
    [features]
  );

  // Merged corridor polygons for all LineString features (dissolves overlapping/touching buffers)
  const mergedStripPolygons = useMemo(() => {
    if (lineFeaturesOnly.length === 0) return [];
    const lines = lineFeaturesOnly.map(lf => lf.coordinates.map(c => ({ lat: c.lat, lng: c.lng })));
    return bufferAndMergeLines(lines, stripBufferVal);
  }, [lineFeaturesOnly, stripBufferVal]);

  const boundaryArea = useMemo(() => {
    let totalArea = 0;
    features.forEach(f => {
      if (f.type === 'Polygon') {
        totalArea += calculatePolygonArea(f.coordinates.map(c => ({ lat: c.lat, lng: c.lng })));
      }
    });
    if (mergedStripPolygons.length > 0) {
      totalArea += mergedStripPolygons.reduce((sum, p) => sum + p.areaHa, 0);
    }
    return totalArea;
  }, [features, mergedStripPolygons]);

  const totalStripLength = useMemo(() => {
    let totalMeters = 0;
    features.forEach(f => {
      if (f.type === 'LineString' && f.coordinates.length > 1) {
        const line = turf.lineString(f.coordinates.map(c => [c.lng, c.lat]));
        totalMeters += turf.length(line, { units: 'meters' });
      }
    });
    return Math.round(totalMeters);
  }, [features]);

  const calculatedGsd = useMemo(() => {
    return (config.camera && config.height) 
      ? Math.round(((config.camera.sensorWidth * config.height * 100) / (config.camera.focalLength * config.camera.imageWidth)) * 100) / 100 
      : (config.gsd || 2.5);
  }, [config.camera, config.height, config.gsd]);

  const batteryCount = useMemo(() => {
    return Math.max(1, Math.ceil((displayOptResult.durationMinutes || 0) / 22));
  }, [displayOptResult.durationMinutes]);

  const handleExportPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      const mapEl = document.querySelector('.leaflet-container') as HTMLElement | null;
      const calculatedGsd = (config.camera && config.height) 
        ? Math.round(((config.camera.sensorWidth * config.height * 100) / (config.camera.focalLength * config.camera.imageWidth)) * 100) / 100 
        : (config.gsd || 2.5);

      await generateFlightPlanPDF({
        projectName: exportName || projectName,
        flightType: 'Strip',
        camera: config.camera,
        altitude: config.height || 200,
        gsd: calculatedGsd,
        areaSizeM2: boundaryArea * 10000,
        stripLengthMeters: totalStripLength,
        stripBufferMeters: config.stripBuffer || 50,
        isStripSplitEnabled: typeof config.stripSplitDistance === 'number' && config.stripSplitDistance > 0,
        stripSplitDistance: config.stripSplitDistance,
        gcpEnabled: true,
        gcpPoints: points,
        gcpDistance: config.gcpDistance || 400,
        gcpStartOffset: config.gcpStartOffset || 10,
        gcpStartNumber: config.gcpStartNumber || 1,
        flightAngle: displayOptResult.angle,
        estimatedDurationMinutes: displayOptResult.durationMinutes,
        mapElement: mapEl
      }, exportName || `RAPOR_${getCleanBaseName(projectName)}`);
    } catch (err) {
      console.error('PDF Export Error:', err);
      alert('PDF raporu oluşturulurken bir hata oluştu.');
    } finally {
      setIsGeneratingPdf(false);
      setShowExportModal(false);
    }
  };

  // Initial Point Generation
  useEffect(() => {
    const generatePoints = (dist: number): { ykns: YKNPoint[], spineSegs: [number, number][][], spineMarkers: YKNPoint[] } => {
      const lineFeatures = features.filter(f => f.type === 'LineString');
      const polygonFeature = features.find(f => f.type === 'Polygon');

      const rawLineGroups: Point[][] = [];
      if (lineFeatures.length > 0) {
        lineFeatures.forEach(lf => {
          const cleaned = sanitizeLineCoords(lf.coordinates.map(c => ({ lat: c.lat, lng: c.lng })));
          if (cleaned.length >= 2) {
            rawLineGroups.push(cleaned);
          }
        });
      } else if (polygonFeature) {
        const cleaned = sanitizeLineCoords(polygonFeature.coordinates.map(c => ({ lat: c.lat, lng: c.lng })));
        if (cleaned.length >= 2) {
          rawLineGroups.push(cleaned);
        }
      }

      if (rawLineGroups.length === 0) return { ykns: [], spineSegs: [], spineMarkers: [] };

      // Optional sub-area polygon filter
      let subAreaPoly: any = null;
      if (config.subAreaKmlData && config.subAreaKmlData.features) {
        const subPolyFeature = config.subAreaKmlData.features.find(f => f.type === 'Polygon');
        if (subPolyFeature) {
          const subCoords = subPolyFeature.coordinates.map(c => [c.lng, c.lat]);
          if (subCoords.length > 0 && (subCoords[0][0] !== subCoords[subCoords.length - 1][0] || subCoords[0][1] !== subCoords[subCoords.length - 1][1])) {
            subCoords.push(subCoords[0]);
          }
          subAreaPoly = turf.polygon([subCoords]);
        }
      }

      const isSplit = typeof config.stripSplitDistance === 'number' && config.stripSplitDistance > 0;
      const rawSegments: Point[][] = rawLineGroups.flatMap(group =>
        isSplit ? splitLineByDistance(group, config.stripSplitDistance!, 20) : [group]
      );

      const stripBuffer = config.stripBuffer || 50;
      const startOffset = config.gcpStartOffset || 10;
      const offsetDist = Math.max(5, stripBuffer - startOffset);

      const resultYKNS: YKNPoint[] = [];
      const allSpineSegmentsLeaflet: [number, number][][] = [];
      const spineMarkersList: YKNPoint[] = [];

      let yknCounter = config.gcpStartNumber || 1;

      rawSegments.forEach((seg, segIdx) => {
        const segCoords = seg.map(p => [p.lng, p.lat] as [number, number]);
        if (segCoords.length < 2) return;

        const spineLine = turf.lineString(segCoords);
        const lineLength = turf.length(spineLine, { units: 'meters' });
        if (lineLength <= 0) return;

        // 1. Densify spine points for display
        const smoothedSpine: [number, number][] = [];
        const sampleStep = 5;
        for (let d = 0; d < lineLength; d += sampleStep) {
          const pt = turf.along(spineLine, d, { units: 'meters' }).geometry.coordinates as [number, number];
          smoothedSpine.push(pt);
        }
        const endPt = turf.along(spineLine, lineLength, { units: 'meters' }).geometry.coordinates as [number, number];
        smoothedSpine.push(endPt);

        allSpineSegmentsLeaflet.push(smoothedSpine.map(p => [p[1], p[0]] as [number, number]));

        // Helper function to add YKN
        const addYknPoint = (lng: number, lat: number) => {
          let isInsideSubArea = true;
          if (subAreaPoly) {
            isInsideSubArea = turf.booleanPointInPolygon(turf.point([lng, lat]), subAreaPoly);
          }
          if (isInsideSubArea) {
            resultYKNS.push({
              id: `ykn-${resultYKNS.length}`,
              name: `YKN${yknCounter++}`,
              lng,
              lat
            });
          }
        };

        // 2. YKN generation for this segment
        const userStartOffset = config.gcpStartOffset || 10;
        const startDist = Math.min(userStartOffset, lineLength / 2);
        const endDist = Math.max(startDist, lineLength - startDist);

        // 1) Start YKN on segment centerline (10m from segment start)
        const startPt = turf.along(spineLine, startDist, { units: 'meters' });
        const [startLng, startLat] = startPt.geometry.coordinates;
        addYknPoint(startLng, startLat);

        // 2) Intermediate YKNs (Alternating perpendicular offsets)
        let sideToggle = (segIdx % 2 === 0) ? 1 : -1;
        let currentD = startDist + dist;

        while (currentD < endDist - (dist * 0.25)) {
          const currPt = turf.along(spineLine, currentD, { units: 'meters' });

          const pPrev = turf.along(spineLine, Math.max(0, currentD - 2), { units: 'meters' });
          const pNext = turf.along(spineLine, Math.min(lineLength, currentD + 2), { units: 'meters' });
          const tangentBearing = turf.bearing(pPrev, pNext);

          const perpendicularBearing = tangentBearing + (sideToggle * 90);

          const dest = turf.destination(currPt, offsetDist, perpendicularBearing, { units: 'meters' });
          const [yknLng, yknLat] = dest.geometry.coordinates;

          addYknPoint(yknLng, yknLat);

          sideToggle *= -1;
          currentD += dist;
        }

        // 3) End YKN on segment centerline (10m from segment end)
        if (endDist > startDist + 5) {
          const endPt = turf.along(spineLine, endDist, { units: 'meters' });
          const [endLng, endLat] = endPt.geometry.coordinates;
          addYknPoint(endLng, endLat);
        }

        // 3. Spine markers for this segment
        let markerDist = 0;
        while (markerDist <= lineLength) {
          const pt = turf.along(spineLine, markerDist, { units: 'meters' });
          const [mLng, mLat] = pt.geometry.coordinates;
          spineMarkersList.push({
            id: `sm-${segIdx}-${spineMarkersList.length}`,
            name: rawSegments.length > 1 ? `P${segIdx + 1}: ${Math.round(markerDist)}m` : `${Math.round(markerDist)}m`,
            lng: mLng,
            lat: mLat
          });
          markerDist += dist;
        }
      });

      return { ykns: resultYKNS, spineSegs: allSpineSegmentsLeaflet, spineMarkers: spineMarkersList };
    };

    const { ykns, spineSegs, spineMarkers: sm } = generatePoints(config.gcpDistance || 400);
    setPoints(ykns);
    setSpineMarkers(sm);
    setSpineSegments(spineSegs);
  }, [features, config]);

  const handleMarkerDragEnd = (id: string, newLat: number, newLng: number) => {
    setPoints(prev => prev.map(p => p.id === id ? { ...p, lat: newLat, lng: newLng } : p));
  };

  const findBestInsertIndex = (lat: number, lng: number, currentPoints: YKNPoint[]): number => {
    if (currentPoints.length < 2) {
      return currentPoints.length;
    }

    const clickPt = turf.point([lng, lat]);
    let minDistance = Infinity;
    let bestIndex = currentPoints.length;

    const firstPt = turf.point([currentPoints[0].lng, currentPoints[0].lat]);
    const distToStart = turf.distance(clickPt, firstPt, { units: 'meters' });

    const lastPt = turf.point([currentPoints[currentPoints.length - 1].lng, currentPoints[currentPoints.length - 1].lat]);
    const distToEnd = turf.distance(clickPt, lastPt, { units: 'meters' });

    for (let i = 0; i < currentPoints.length - 1; i++) {
      const p1 = currentPoints[i];
      const p2 = currentPoints[i + 1];
      const line = turf.lineString([[p1.lng, p1.lat], [p2.lng, p2.lat]]);
      const distToSeg = turf.pointToLineDistance(clickPt, line, { units: 'meters' });

      if (distToSeg < minDistance) {
        minDistance = distToSeg;
        bestIndex = i + 1;
      }
    }

    if (distToStart < minDistance * 0.7) {
      return 0;
    }
    if (distToEnd < minDistance * 0.7) {
      return currentPoints.length;
    }

    return bestIndex;
  };

  const insertPointAtIndex = (lat: number, lng: number, targetIndex: number) => {
    const newId = `ykn-${Date.now()}`;
    const startNum = config.gcpStartNumber || 1;
    setPoints(prev => {
      const updated = [...prev];
      const idx = Math.max(0, Math.min(targetIndex, updated.length));
      updated.splice(idx, 0, { id: newId, name: '', lat, lng });
      return updated.map((p, i) => ({
        ...p,
        name: `YKN${i + startNum}`
      }));
    });
  };

  const handleAddPoint = (lat: number, lng: number) => {
    const targetIdx = findBestInsertIndex(lat, lng, points);
    insertPointAtIndex(lat, lng, targetIdx);
    setIsAddingPoint(false);
  };

  const handleDeletePoint = (id: string) => {
    setPoints(prev => {
      const filtered = prev.filter(p => p.id !== id);
      const startNum = config.gcpStartNumber || 1;
      return filtered.map((p, i) => ({ ...p, name: `YKN${i + startNum}` }));
    });
  };

  const getTileLayer = () => {
    switch (mapProvider) {
      case 'Google Satellite':
        return <TileLayer url="https://mt1.google.com/vt/lyrs=s&hl=tr&gl=TR&x={x}&y={y}&z={z}" attribution="&copy; Google" crossOrigin="anonymous" maxZoom={22} maxNativeZoom={20} />;
      case 'Google Hybrid':
        return <TileLayer url="https://mt1.google.com/vt/lyrs=y&hl=tr&gl=TR&x={x}&y={y}&z={z}" attribution="&copy; Google" crossOrigin="anonymous" maxZoom={22} maxNativeZoom={20} />;
      case 'Esri Satellite':
      case 'Esri World Imagery':
        return <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" attribution="&copy; Esri" crossOrigin="anonymous" maxZoom={22} maxNativeZoom={19} />;
      case 'OpenStreetMap':
        return <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap" crossOrigin="anonymous" maxZoom={22} maxNativeZoom={19} />;
      case 'OpenTopoMap':
        return <TileLayer url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png" attribution="&copy; OpenTopoMap" crossOrigin="anonymous" maxZoom={22} maxNativeZoom={17} />;
      default:
        return <TileLayer url="https://mt1.google.com/vt/lyrs=y&hl=tr&gl=TR&x={x}&y={y}&z={z}" attribution="&copy; Google" crossOrigin="anonymous" maxZoom={22} maxNativeZoom={20} />;
    }
  };

  const pointConnections = useMemo(() => {
    const connections: { from: YKNPoint; to: YKNPoint; distance: number; index: number }[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const from = points[i];
      const to = points[i + 1];
      const dist = turf.distance([from.lng, from.lat], [to.lng, to.lat], { units: 'meters' });
      connections.push({ from, to, distance: Math.round(dist), index: i });
    }
    return connections;
  }, [points]);

  const handleExport = (type: 'flight_plan' | 'ykn_plan' = exportType) => {
    const polygonFeature = features.find(f => f.type === 'Polygon');
    const lineFeature = features.find(f => f.type === 'LineString');

    let ucusPlaniKml = '';
    let tahditKml = '';

    if (type === 'ykn_plan' && polygonFeature) {
      tahditKml += `
    <Placemark>
      <name>2-TAHDIT</name>
      <Style>
        <LineStyle><color>ff0000ff</color><width>3</width></LineStyle>
        <PolyStyle><fill>0</fill></PolyStyle>
      </Style>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              ${polygonFeature.coordinates.map(c => `${c.lng},${c.lat},0`).join(' ')}
              ${polygonFeature.coordinates[0].lng},${polygonFeature.coordinates[0].lat},0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>`;
    }

    const allLineFeatures = features.filter(f => f.type === 'LineString');
    const closeRing = (ring: Point[]) =>
      ring.length > 0 && (ring[0].lat !== ring[ring.length - 1].lat || ring[0].lng !== ring[ring.length - 1].lng)
        ? [...ring, ring[0]]
        : ring;
    const renderKmlPolygon = (name: string, outer: Point[], holes: Point[][] = []) => {
      const closedOuter = closeRing(outer);
      const innerBoundaries = holes.map(hole => {
        const closedHole = closeRing(hole);
        return `
        <innerBoundaryIs>
          <LinearRing>
            <coordinates>
              ${closedHole.map(c => `${c.lng},${c.lat},0`).join(' ')}
            </coordinates>
          </LinearRing>
        </innerBoundaryIs>`;
      }).join('');
      return `
    <Placemark>
      <name>${name}</name>
      <Style>
        <LineStyle><color>ff7fffff</color><width>3</width></LineStyle>
        <PolyStyle><color>807fffff</color><fill>1</fill></PolyStyle>
      </Style>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              ${closedOuter.map(c => `${c.lng},${c.lat},0`).join(' ')}
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>${innerBoundaries}
      </Polygon>
    </Placemark>`;
    };

    if (allLineFeatures.length > 0) {
      if (type === 'ykn_plan') {
        allLineFeatures.forEach((lf, lIdx) => {
          tahditKml += `
    <Placemark>
      <name>${allLineFeatures.length > 1 ? `2-TAHDIT (${lIdx + 1})` : '2-TAHDIT'}</name>
      <Style>
        <LineStyle><color>ff0000ff</color><width>3</width></LineStyle>
      </Style>
      <LineString>
        <coordinates>
          ${lf.coordinates.map(c => `${c.lng},${c.lat},0`).join(' ')}
        </coordinates>
      </LineString>
    </Placemark>`;
        });
      }

      if (isStripSplit) {
        let partNum = 1;
        allLineFeatures.forEach(lf => {
          const linePts = lf.coordinates.map(c => ({ lat: c.lat, lng: c.lng }));
          const splitSegs = splitLineByDistance(linePts, config.stripSplitDistance!, 20);
          splitSegs.forEach(seg => {
            const bufferedPolys = bufferSingleLine(seg, stripBufferVal);
            if (bufferedPolys.length > 0) {
              bufferedPolys.forEach(bp => {
                ucusPlaniKml += renderKmlPolygon(`1-UCUS_PLANI (Bölüm ${partNum})`, bp.outer, bp.holes);
              });
            } else {
              const expanded = expandLineToPolygon(seg, stripBufferVal);
              if (expanded.length >= 3) {
                ucusPlaniKml += renderKmlPolygon(`1-UCUS_PLANI (Bölüm ${partNum})`, expanded);
              }
            }
            partNum++;
          });
        });
      } else {
        mergedStripPolygons.forEach((bp, idx) => {
          const label = mergedStripPolygons.length > 1 ? `1-UCUS_PLANI (Alan ${idx + 1})` : '1-UCUS_PLANI';
          ucusPlaniKml += renderKmlPolygon(label, bp.outer, bp.holes);
        });
      }
    }

    if (config.subAreaKmlData) {
      const subAreaFeature = config.subAreaKmlData.features.find(f => f.type === 'Polygon');
      if (subAreaFeature) {
        ucusPlaniKml += `
    <Placemark>
      <name>1-UCUS_PLANI (Alt Alan)</name>
      <Style>
        <LineStyle><color>ff00ffff</color><width>2</width></LineStyle>
        <PolyStyle><fill>0</fill></PolyStyle>
      </Style>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              ${subAreaFeature.coordinates.map(c => `${c.lng},${c.lat},0`).join(' ')}
              ${subAreaFeature.coordinates[0].lng},${subAreaFeature.coordinates[0].lat},0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>`;
      }
    }

    let yknKml = '';
    if (type === 'ykn_plan') {
      yknKml = points.map(p => `
    <Placemark>
      <name>${p.name}</name>
      <Point><coordinates>${p.lng},${p.lat},0</coordinates></Point>
    </Placemark>`).join('');
    }

    const downloadFileName = exportName;

    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${downloadFileName}</name>
    ${ucusPlaniKml}
    ${tahditKml}
    ${yknKml}
  </Document>
</kml>`;

    const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${downloadFileName}.kml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setShowExportModal(false);
  };

  return (
    <div className="w-full flex flex-col bg-slate-50 text-slate-800 h-full animate-in overflow-hidden">
      <Header title="Şeritvari Uçuş Planı" onBack={onBack} />

      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden relative">
        {/* Sol Panel (Masaüstü): Telemetri, YKN Listesi & Aksiyonlar */}
        <div className="hidden lg:flex w-[380px] xl:w-[420px] 2xl:w-[460px] shrink-0 h-full overflow-y-auto bg-slate-50 border-r border-slate-200 p-5 flex-col justify-between z-20 custom-scrollbar">
          <div className="space-y-4">
            {/* Proje Başlığı */}
            <div className="p-4 bg-white rounded-2xl border border-slate-200/80 shadow-sm space-y-1.5">
              <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest block">Proje Adı</span>
              <p className="text-sm font-black text-slate-900 truncate font-mono">{projectName}</p>
              <div className="flex items-center gap-2 pt-1">
                <span className="px-2.5 py-0.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-black uppercase tracking-wider">
                  Şeritvari Koridor Haritalama
                </span>
                {config.isGcpEnabled && (
                  <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black uppercase tracking-wider">
                    YKN Aktif
                  </span>
                )}
              </div>
            </div>

            {/* Telemetri Kartları */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3.5 bg-white rounded-2xl border border-slate-200/80 shadow-sm">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider block mb-1">Şerit Uzunluğu</span>
                <span className="text-sm font-black text-slate-900">{totalStripLength} m</span>
              </div>

              <div className="p-3.5 bg-white rounded-2xl border border-slate-200/80 shadow-sm">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider block mb-1">Toplam YKN</span>
                <span className="text-sm font-black text-blue-600 font-mono">
                  {config.isGcpEnabled && points.length > 0 ? `${points.length} Adet` : '0'}
                </span>
              </div>

              <div className="p-3.5 bg-white rounded-2xl border border-slate-200/80 shadow-sm">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider block mb-1">Uçuş Açısı</span>
                <span className="text-sm font-black text-emerald-600 font-mono">{displayOptResult.angle}°</span>
              </div>

              <div className="p-3.5 bg-white rounded-2xl border border-slate-200/80 shadow-sm">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider block mb-1">Uçuş Süresi</span>
                <span className="text-sm font-black text-purple-600 font-mono">
                  ~{displayOptResult.durationText || formatDurationText(displayOptResult.durationMinutes)}
                </span>
              </div>

              <div className="p-3.5 bg-white rounded-2xl border border-slate-200/80 shadow-sm col-span-2 flex items-center justify-between">
                <div>
                  <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider block">Batarya Hesabı</span>
                  <span className="text-[11px] text-slate-500 font-medium">DJI Pilot 2 (~22 dk / batarya)</span>
                </div>
                <div className="flex items-center gap-1.5 px-3 py-1 bg-amber-50 border border-amber-200 rounded-xl text-amber-700 font-black text-sm font-mono">
                  <i className="fas fa-battery-three-quarters text-xs text-amber-600"></i>
                  <span>~{batteryCount} Batarya</span>
                </div>
              </div>
            </div>

            {/* YKN Yönetim & Nokta Listesi */}
            {config.isGcpEnabled && (
              <div className="p-4 bg-white rounded-2xl border border-slate-200/80 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <i className="fas fa-crosshairs text-blue-600 text-xs"></i>
                    <span className="text-[10px] font-black text-slate-800 uppercase tracking-wider">YKN Yönetimi</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsAddingPoint(!isAddingPoint)}
                    className={`px-3 py-1 rounded-xl text-[10px] font-black uppercase tracking-wider shadow-sm transition-all flex items-center gap-1 border ${
                      isAddingPoint
                        ? 'bg-orange-500 text-white border-orange-400 animate-pulse'
                        : 'bg-blue-600 text-white border-blue-500 hover:bg-blue-700'
                    }`}
                  >
                    <i className={`fas ${isAddingPoint ? 'fa-times' : 'fa-plus'} text-[9px]`}></i>
                    <span>{isAddingPoint ? 'İptal' : 'Nokta Ekle'}</span>
                  </button>
                </div>

                {isAddingPoint && (
                  <p className="text-[10px] text-orange-600 font-bold bg-orange-50 p-2 rounded-xl border border-orange-200">
                    💡 Harita üzerinde istediğiniz bir konuma tıklayarak yeni YKN ekleyin.
                  </p>
                )}

                {/* Kaydırılabilir YKN Listesi */}
                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
                  {points.map((p) => (
                    <div key={p.id} className="flex items-center justify-between p-2.5 bg-slate-50 hover:bg-slate-100 rounded-xl border border-slate-200/80 text-xs transition-colors">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[9px] font-black shrink-0">
                          {p.name.replace('YKN', '')}
                        </span>
                        <div className="truncate">
                          <span className="font-bold text-slate-800 font-mono text-[11px] block">{p.name}</span>
                          <span className="text-[9px] text-slate-400 font-mono block">
                            {p.lat.toFixed(5)}, {p.lng.toFixed(5)}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeletePoint(p.id)}
                        className="w-6 h-6 text-red-500 hover:bg-red-50 rounded-lg flex items-center justify-center transition-colors shrink-0"
                        title="Noktayı Sil"
                      >
                        <i className="fas fa-trash-alt text-[10px]"></i>
                      </button>
                    </div>
                  ))}
                  {points.length === 0 && (
                    <p className="text-[10px] text-slate-400 text-center py-2">Henüz YKN noktası eklenmedi.</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Dışa Aktar Butonları */}
          <div className="space-y-2 pt-4">
            <button
              onClick={() => handleOpenExportModal('flight_plan')}
              className="w-full py-3 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white rounded-2xl font-black uppercase tracking-[0.1em] text-xs shadow-md shadow-blue-600/20 transition-all flex items-center justify-center gap-2"
            >
              <i className="fas fa-plane-departure"></i>
              <span>UÇUŞ PLANINI İNDİR (KML)</span>
            </button>
            {config.isGcpEnabled && (
              <button
                onClick={() => handleOpenExportModal('ykn_plan')}
                className="w-full py-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 active:scale-95 rounded-2xl font-black uppercase tracking-[0.1em] text-xs shadow-sm transition-all flex items-center justify-center gap-2"
              >
                <i className="fas fa-map-marked-alt text-blue-600"></i>
                <span>YKN PLANINI İNDİR (KML)</span>
              </button>
            )}
            <button
              onClick={() => handleOpenExportModal('pdf_summary')}
              className="w-full py-3 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white rounded-2xl font-black uppercase tracking-[0.1em] text-xs shadow-md shadow-rose-600/20 transition-all flex items-center justify-center gap-2"
            >
              <i className="fas fa-file-pdf"></i>
              <span>PDF ÖZETİ / RAPORU OLUŞTUR</span>
            </button>
          </div>
        </div>

        {/* Sağ Panel: Geniş Harita */}
        <div className="flex-1 relative z-10 h-full flex flex-col">
          {/* Harita Katman ve YKN Butonu (Üst Sağ) */}
          <div className="absolute top-4 right-4 z-[500] flex items-center gap-2">
            <select
              value={mapProvider}
              onChange={(e) => {
                setMapProvider(e.target.value);
                localStorage.setItem('default_map_provider', e.target.value);
              }}
              className="bg-slate-900/85 backdrop-blur-md text-white border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold focus:outline-none focus:border-blue-500 shadow-xl cursor-pointer"
            >
              <option value="Google Satellite">Google Uydu</option>
              <option value="Google Hybrid">Google Hibrit</option>
              <option value="OpenStreetMap">OpenStreetMap</option>
              <option value="OpenTopoMap">Topografya</option>
            </select>

            <button 
              onClick={() => setIsAddingPoint(!isAddingPoint)}
              className={`px-3 py-1.5 rounded-xl flex items-center gap-1.5 shadow-xl font-black text-xs uppercase tracking-wider active:scale-95 transition-all border ${
                isAddingPoint ? 'bg-orange-500 text-white border-orange-400 animate-pulse' : 'bg-blue-600 text-white border-blue-500'
              }`}
            >
              <i className={`fas ${isAddingPoint ? 'fa-times' : 'fa-plus'} text-xs`}></i>
              <span>{isAddingPoint ? 'İptal' : 'YKN Ekle'}</span>
            </button>
          </div>

          {isAddingPoint && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-[1000] pointer-events-none">
              <div className="bg-orange-500 text-white px-4 py-2 rounded-full shadow-2xl font-black text-[10px] uppercase tracking-widest flex items-center gap-2 border border-orange-400">
                <i className="fas fa-mouse-pointer"></i>
                Harita üzerinde bir noktaya tıklayın
              </div>
            </div>
          )}

          <MapContainer center={[39, 35]} zoom={6} maxZoom={22} style={{ height: '100%', width: '100%' }} zoomControl={false} attributionControl={false}>
            <ZoomControl position="bottomright" />
            {getTileLayer()}
            <FitBounds features={features} subArea={config.subAreaKmlData} />
            <MapClickHandler active={isAddingPoint} onMapClick={handleAddPoint} />
          
          {features.map((f, i) => {
            if (f.type === 'Polygon') {
              return (
                <Polygon 
                  key={i} 
                  positions={f.coordinates.map(c => [c.lat, c.lng] as [number, number])} 
                  color="red" 
                  fillOpacity={0} 
                  weight={3} 
                />
              );
            } else if (f.type === 'LineString') {
              const linePts = f.coordinates.map(c => ({ lat: c.lat, lng: c.lng }));
              const splitSegs = isStripSplit ? splitLineByDistance(linePts, config.stripSplitDistance!, 20) : [];

              return (
                <React.Fragment key={i}>
                  <Polyline positions={f.coordinates.map(c => [c.lat, c.lng] as [number, number])} color="red" weight={3} />
                  {isStripSplit && splitSegs.flatMap((seg, sIdx) => {
                    const bufferedPolys = bufferSingleLine(seg, stripBufferVal);
                    if (bufferedPolys.length === 0) {
                      const expanded = expandLineToPolygon(seg, stripBufferVal);
                      return [
                        <Polygon
                          key={`seg-${i}-${sIdx}`}
                          positions={expanded.map(c => [c.lat, c.lng] as [number, number])}
                          color="#ffff7f"
                          fillColor="#ffff7f"
                          fillOpacity={0.5}
                          weight={3}
                        />
                      ];
                    }
                    return bufferedPolys.map((bp, bpIdx) => (
                      <Polygon
                        key={`seg-${i}-${sIdx}-${bpIdx}`}
                        positions={
                          bp.holes.length > 0
                            ? [
                                bp.outer.map(c => [c.lat, c.lng] as [number, number]),
                                ...bp.holes.map(h => h.map(c => [c.lat, c.lng] as [number, number]))
                              ]
                            : bp.outer.map(c => [c.lat, c.lng] as [number, number])
                        }
                        color="#ffff7f"
                        fillColor="#ffff7f"
                        fillOpacity={0.5}
                        weight={3}
                      />
                    ));
                  })}
                </React.Fragment>
              );
            }
            return null;
          })}

          {!isStripSplit && mergedStripPolygons.map((bp, mIdx) => (
            <Polygon
              key={`merged-strip-${mIdx}`}
              positions={
                bp.holes.length > 0
                  ? [
                      bp.outer.map(c => [c.lat, c.lng] as [number, number]),
                      ...bp.holes.map(h => h.map(c => [c.lat, c.lng] as [number, number]))
                    ]
                  : bp.outer.map(c => [c.lat, c.lng] as [number, number])
              }
              color="#ffff7f"
              fillColor="#ffff7f"
              fillOpacity={0.5}
              weight={3}
            />
          ))}

          {config.subAreaKmlData?.features.map((f, i) => {
            if (f.type === 'Polygon') {
              return <Polygon key={`sub-${i}`} positions={f.coordinates.map(c => [c.lat, c.lng] as [number, number])} color="#d946ef" fillOpacity={0.1} weight={2} dashArray="5, 5" />;
            }
            return null;
          })}
          
          {spineSegments.map((seg, i) => (
            <Polyline key={`spine-seg-${i}`} positions={seg} color={i % 2 === 0 ? "#ef4444" : "#f59e0b"} weight={3} opacity={1} />
          ))}

          {/* Spine Markers */}
          {spineMarkers.map((m) => (
            <Marker 
              key={m.id} 
              position={[m.lat, m.lng]}
              icon={L.divIcon({
                className: 'bg-transparent',
                html: `
                  <div class="flex flex-col items-center">
                    <div class="w-2 h-2 bg-red-600 rounded-full border border-white shadow-sm"></div>
                    <div class="bg-white/90 px-1 rounded text-[8px] font-black text-red-600 mt-0.5 whitespace-nowrap border border-red-200">${m.name}</div>
                  </div>
                `,
                iconSize: [40, 20],
                iconAnchor: [20, 4]
              })}
            />
          ))}

          {points.map((p, idx) => (
            <Marker 
              key={p.id} 
              position={[p.lat, p.lng]} 
              draggable={true}
              icon={L.divIcon({
                className: 'custom-ykn-marker',
                html: `<div class="flex flex-col items-center">
                        <div class="w-6 h-6 bg-blue-600 rounded-full border-2 border-white shadow-lg flex items-center justify-center text-[10px] font-black text-white">${p.name.replace('YKN', '')}</div>
                        <div class="bg-slate-900/80 text-white text-[8px] font-black px-1 rounded mt-0.5 whitespace-nowrap">${p.name}</div>
                      </div>`,
                iconSize: [40, 40],
                iconAnchor: [20, 20]
              })}
              eventHandlers={{
                dragend: (e) => {
                  const marker = e.target;
                  const position = marker.getLatLng();
                  handleMarkerDragEnd(p.id, position.lat, position.lng);
                },
              }}
            >
              <Popup>
                <div className="font-black text-slate-900 mb-2">{p.name}</div>
                <button onClick={() => handleDeletePoint(p.id)} className="w-full py-1.5 bg-red-50 text-red-600 rounded border border-red-100 text-[9px] font-black uppercase tracking-widest hover:bg-red-100 transition-colors">SİL</button>
              </Popup>
            </Marker>
          ))}

          {pointConnections.map((conn, i) => {
            const midLat = (conn.from.lat + conn.to.lat) / 2;
            const midLng = (conn.from.lng + conn.to.lng) / 2;
            const fromNum = conn.from.name.replace('YKN', '');
            const toNum = conn.to.name.replace('YKN', '');

            return (
              <React.Fragment key={i}>
                <Polyline positions={[[conn.from.lat, conn.from.lng], [conn.to.lat, conn.to.lng]]} color="#3b82f6" weight={2} dashArray="4, 4" />
                <Marker 
                  position={[midLat, midLng]} 
                  icon={L.divIcon({
                    className: 'custom-conn-badge',
                    html: `
                      <div title="YKN${fromNum} ile YKN${toNum} arasına yeni nokta ekle" class="group flex items-center gap-1.5 bg-white hover:bg-blue-600 text-slate-700 hover:text-white px-2 py-0.5 rounded-full shadow-md border border-slate-300 hover:border-blue-500 transition-all cursor-pointer select-none">
                        <i class="fas fa-plus text-[8px] text-blue-600 group-hover:text-white"></i>
                        <span class="text-[9px] font-black">${conn.distance}m</span>
                      </div>
                    `,
                    iconSize: [64, 22],
                    iconAnchor: [32, 11]
                  })}
                  eventHandlers={{
                    click: (e) => {
                      L.DomEvent.stopPropagation(e.originalEvent);
                      insertPointAtIndex(midLat, midLng, conn.index + 1);
                    }
                  }}
                />
              </React.Fragment>
            );
          })}
          </MapContainer>
        </div>
      </div>

      <div className="lg:hidden bg-white px-5 py-3 border-t border-slate-200 flex flex-col gap-2.5 shrink-0 shadow-lg">
        <div className="grid grid-cols-4 gap-2 w-full py-1 text-center">
          <div className="flex flex-col items-center">
            <span className="text-[8px] font-black text-slate-400 uppercase tracking-wider leading-none mb-1">Şerit Uzunluğu</span>
            <span className="text-[11px] font-black text-slate-900">{totalStripLength} m</span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-[8px] font-black text-slate-400 uppercase tracking-wider leading-none mb-1">Toplam YKN</span>
            <span className="text-[11px] font-black text-blue-600 font-mono">
              {config.isGcpEnabled && points.length > 0 ? `${points.length} Adet` : '0'}
            </span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-[8px] font-black text-slate-400 uppercase tracking-wider leading-none mb-1">Uçuş Açısı</span>
            <span className="text-[11px] font-black text-emerald-600 font-mono">{displayOptResult.angle}°</span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-[8px] font-black text-slate-400 uppercase tracking-wider leading-none mb-1">Uçuş Süresi</span>
            <span className="text-[11px] font-black text-purple-600 font-mono">~{displayOptResult.durationText || formatDurationText(displayOptResult.durationMinutes)}</span>
          </div>
        </div>
        <div className="flex gap-2 w-full">
          <button 
            onClick={() => handleOpenExportModal('flight_plan')} 
            className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-black uppercase tracking-[0.1em] text-[10px] shadow-md shadow-blue-600/20 active:scale-95 transition-all flex items-center justify-center gap-1.5"
          >
            <i className="fas fa-plane-departure"></i>UÇUŞ PLANI
          </button>
          {config.isGcpEnabled && (
            <button 
              onClick={() => handleOpenExportModal('ykn_plan')} 
              className="flex-1 py-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-xl font-black uppercase tracking-[0.1em] text-[10px] shadow-sm active:scale-95 transition-all flex items-center justify-center gap-1.5"
            >
              <i className="fas fa-map-marked-alt text-blue-600"></i>YKN PLANI
            </button>
          )}
          <button 
            onClick={() => handleOpenExportModal('pdf_summary')} 
            className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-black uppercase tracking-[0.1em] text-[10px] shadow-md shadow-rose-600/20 active:scale-95 transition-all flex items-center justify-center gap-1.5"
          >
            <i className="fas fa-file-pdf"></i>PDF ÖZETİ
          </button>
        </div>
      </div>

      {showExportModal && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-6 animate-in fade-in">
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setShowExportModal(false)}></div>
          <div className="bg-white w-full max-w-sm rounded-[32px] shadow-2xl relative overflow-hidden p-6 animate-in zoom-in-95 duration-200">
            <div className="space-y-4">
              <div className="space-y-1">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Dışa Aktar</p>
                <div className={`grid ${config.isGcpEnabled ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 p-1 bg-slate-100 rounded-2xl`}>
                  <button 
                    onClick={() => setExportType('flight_plan')} 
                    className={`py-2 rounded-xl text-[9px] font-black uppercase tracking-wider transition-all ${exportType === 'flight_plan' ? 'bg-emerald-600 text-white shadow-md' : 'text-slate-600'}`}
                  >
                    Uçuş Planı
                  </button>
                  {config.isGcpEnabled && (
                    <button 
                      onClick={() => setExportType('ykn_plan')} 
                      className={`py-2 rounded-xl text-[9px] font-black uppercase tracking-wider transition-all ${exportType === 'ykn_plan' ? 'bg-blue-600 text-white shadow-md' : 'text-slate-600'}`}
                    >
                      YKN Planı
                    </button>
                  )}
                  <button 
                    onClick={() => setExportType('pdf_summary')} 
                    className={`py-2 rounded-xl text-[9px] font-black uppercase tracking-wider transition-all ${exportType === 'pdf_summary' ? 'bg-rose-600 text-white shadow-md' : 'text-slate-600'}`}
                  >
                    PDF Raporu
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-2">Dosya Adı</label>
                <input 
                  type="text" 
                  value={exportName} 
                  onChange={(e) => setExportName(e.target.value)} 
                  className="w-full p-3.5 bg-slate-100 border border-slate-200 rounded-2xl font-bold text-slate-900 focus:outline-none focus:border-blue-500 text-xs" 
                  placeholder="Dosya adı giriniz..." 
                  autoFocus 
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button 
                  onClick={() => setShowExportModal(false)} 
                  className="flex-1 py-3.5 bg-slate-100 text-slate-600 rounded-2xl font-black uppercase tracking-widest text-[10px] active:scale-95 transition-all hover:bg-slate-200"
                >
                  İPTAL
                </button>
                <button 
                  disabled={isGeneratingPdf}
                  onClick={() => exportType === 'pdf_summary' ? handleExportPdf() : handleExport(exportType)} 
                  className={`flex-1 py-3.5 text-white rounded-2xl font-black uppercase tracking-widest text-[10px] shadow-lg active:scale-95 transition-all flex items-center justify-center gap-2 ${
                    exportType === 'pdf_summary' ? 'bg-rose-600 hover:bg-rose-700 shadow-rose-200' : exportType === 'flight_plan' ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-200' : 'bg-blue-600 hover:bg-blue-700 shadow-blue-200'
                  }`}
                >
                  {isGeneratingPdf ? (
                    <>
                      <i className="fas fa-spinner fa-spin text-xs"></i>
                      <span>RAPORLANIYOR...</span>
                    </>
                  ) : (
                    <span>İNDİR</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default GCPStripPlanDisplay;
