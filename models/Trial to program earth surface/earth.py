import csv
import glob
import os
import numpy as np
from PIL import Image
import trimesh
from dbfread import DBF
from pygltflib import GLTF2, Node

# ==========================================
# CONFIGURATION (Matches your folder files)
# ==========================================
HEIGHTMAP_PATH = "gebco_08_rev_elev_5400x2700.jpg"
TEXTURE_PATH   = "world.topo.bathy.200401.3x5400x2700.jpg"
AIRPORTS_CSV   = "airports.csv"
PLACES_FOLDER  = "ne_10m_populated_places"
OUTPUT_GLB     = "earth_dispatcher.glb"

GLOBE_RADIUS   = 10.0    # Base sea-level radius in your renderer units
MAX_MOUNTAIN_H = 0.35    # Max height of Everest above GLOBE_RADIUS (~25x exaggeration)
LON_SEGMENTS   = 540     # Mesh longitude resolution
LAT_SEGMENTS   = 270     # Mesh latitude resolution

# Airport filtering
ALLOWED_AIRPORT_TYPES = {"large_airport"}  # Add "medium_airport" for ~4,500 regional hubs

# City building placeholder settings
MIN_CITY_POPULATION   = 250000  # Minimum population to generate 3D skyline blocks (~1,800 major cities)
BUILDING_BASE_WIDTH   = 0.014   # Footprint width of individual placeholder towers
BUILDING_MAX_HEIGHT   = 0.095   # Max skyscraper height for megacities (Tokyo, Cairo, NYC, etc.)
BUILDING_COLOR_RGBA   = [235, 220, 185, 255]  # Warm off-white/lit concrete tone


# ==========================================
# 1. LOAD HEIGHTMAP & TEXTURE
# ==========================================
print("Loading NASA elevation and color maps...")
height_img = Image.open(HEIGHTMAP_PATH).convert("L")
height_data = np.asarray(height_img, dtype=np.float32) / 255.0
h_rows, h_cols = height_data.shape

color_img = Image.open(TEXTURE_PATH).convert("RGB")


def sample_elevation(lat_deg, lon_deg):
    """Bilinear interpolation on the equirectangular heightmap."""
    u = ((lon_deg + 180.0) % 360.0) / 360.0
    v = (90.0 - np.clip(lat_deg, -90.0, 90.0)) / 180.0

    x = u * (h_cols - 1)
    y = v * (h_rows - 1)

    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    x1 = np.clip(x0 + 1, 0, h_cols - 1)
    y1 = np.clip(y0 + 1, 0, h_rows - 1)

    dx = x - x0
    dy = y - y0

    top = height_data[y0, x0] * (1.0 - dx) + height_data[y0, x1] * dx
    bottom = height_data[y1, x0] * (1.0 - dx) + height_data[y1, x1] * dx
    return top * (1.0 - dy) + bottom * dy


def latlon_to_xyz(lat_deg, lon_deg, radius):
    """
    Standard glTF Right-Handed Y-Up Coordinate System:
      +Y = North Pole (lat +90)
      +Z = Prime Meridian / Equator (lat 0, lon 0)
      +X = East (lat 0, lon +90)
    """
    lat = np.radians(lat_deg)
    lon = np.radians(lon_deg)
    x = radius * np.cos(lat) * np.sin(lon)
    y = radius * np.sin(lat)
    z = radius * np.cos(lat) * np.cos(lon)
    return x, y, z


def local_surface_basis(pos_vec):
    """Returns orthonormal (east, north, up) unit vectors at a 3D globe surface point."""
    up = pos_vec / np.linalg.norm(pos_vec)
    world_y = np.array([0.0, 1.0, 0.0])
    if abs(np.dot(up, world_y)) > 0.999:
        world_y = np.array([0.0, 0.0, 1.0])
    east = np.cross(world_y, up)
    east /= np.linalg.norm(east)
    north = np.cross(up, east)
    return east, north, up


# ==========================================
# 2. GENERATE DISPLACED SPHERE MESH
# ==========================================
print(f"Building {LON_SEGMENTS}x{LAT_SEGMENTS} 3D terrain mesh...")
lats = np.linspace(90.0, -90.0, LAT_SEGMENTS + 1)
lons = np.linspace(-180.0, 180.0, LON_SEGMENTS + 1)
lon_grid, lat_grid = np.meshgrid(lons, lats)

elev_grid = sample_elevation(lat_grid, lon_grid)
radius_grid = GLOBE_RADIUS + (elev_grid * MAX_MOUNTAIN_H)

x, y, z = latlon_to_xyz(lat_grid, lon_grid, radius_grid)
vertices = np.column_stack((x.ravel(), y.ravel(), z.ravel()))

u_grid = (lon_grid + 180.0) / 360.0
v_grid = 1.0 - ((90.0 - lat_grid) / 180.0)
uvs = np.column_stack((u_grid.ravel(), v_grid.ravel()))

stride = LON_SEGMENTS + 1
i_idx, j_idx = np.meshgrid(np.arange(LAT_SEGMENTS), np.arange(LON_SEGMENTS), indexing="ij")
v0 = (i_idx * stride + j_idx).ravel()
v1 = v0 + 1
v2 = v0 + stride
v3 = v2 + 1

faces = np.empty((v0.size * 2, 3), dtype=np.int32)
faces[0::2] = np.column_stack((v0, v2, v1))
faces[1::2] = np.column_stack((v1, v2, v3))

earth_material = trimesh.visual.material.PBRMaterial(
    baseColorTexture=color_img,
    metallicFactor=0.0,
    roughnessFactor=0.85
)
earth_visual = trimesh.visual.TextureVisuals(uv=uvs, material=earth_material)
earth_mesh = trimesh.Trimesh(vertices=vertices, faces=faces, visual=earth_visual, process=False)


# ==========================================
# 3. BUILD POPULATED AREA 3D BUILDINGS
# ==========================================
dbf_files = glob.glob(os.path.join(PLACES_FOLDER, "*.dbf"))
if not dbf_files:
    raise FileNotFoundError(f"Could not find a .dbf file inside '{PLACES_FOLDER}'.")

print(f"Reading populated places from {dbf_files[0]}...")
cities = []
for rec in DBF(dbf_files[0], encoding="utf-8", char_decode_errors="replace"):
    pop = rec.get("POP_MAX") or rec.get("POP_MIN") or 0
    lat = rec.get("LATITUDE")
    lon = rec.get("LONGITUDE")
    name = (rec.get("NAME") or rec.get("NAMEASCII") or "").strip()
    country = (rec.get("ADM0NAME") or rec.get("ISO_A2") or "").strip()

    if lat is None or lon is None or pop < MIN_CITY_POPULATION:
        continue

    cities.append({
        "name": name,
        "country": country,
        "lat": float(lat),
        "lon": float(lon),
        "pop": int(pop),
    })

print(f"Generating 3D building clusters for {len(cities)} major cities...")
# Prebuild unit box (1x1x1 centered at X=0, Z=0, Y in) for fast vectorized cloning
unit_box = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
unit_box.vertices[:, 1] += 0.5  # Base sits at Y = 0
box_verts = unit_box.vertices
box_faces = unit_box.faces

all_bldg_verts = []
all_bldg_faces = []
vert_offset = 0

# Deterministic cluster layout: (offset_east, offset_north, width_mult, height_mult)
CLUSTER_OFFSETS = [
    (0.0,   0.0,   1.15, 1.00),  # Central tallest tower
    (0.015, 0.010, 0.85, 0.72),  # NE tower
    (-0.014, 0.012, 0.80, 0.65), # NW tower
    (0.010, -0.015, 0.75, 0.55), # SE block
    (-0.012, -0.011, 0.70, 0.48) # SW block
]

for city in cities:
    elev_norm = float(sample_elevation(np.array(city["lat"]), np.array(city["lon"])))
    # Sink base slightly (-0.004) so buildings anchor cleanly into sloped terrain
    r = GLOBE_RADIUS + (elev_norm * MAX_MOUNTAIN_H) - 0.004
    cx, cy, cz = latlon_to_xyz(city["lat"], city["lon"], r)
    center = np.array([cx, cy, cz])
    east, north, up = local_surface_basis(center)

    # Scale city size smoothly from MIN_CITY_POPULATION up to 20M+ megacities
    pop_factor = np.clip((np.log10(city["pop"]) - 5.3) / 2.0, 0.25, 1.35)
    num_towers = 5 if city["pop"] >= 2_000_000 else (4 if city["pop"] >= 750_000 else 3)

    for ox, oz, w_mult, h_mult in CLUSTER_OFFSETS[:num_towers]:
        w = BUILDING_BASE_WIDTH * w_mult * (0.7 + 0.4 * pop_factor)
        h = BUILDING_MAX_HEIGHT * h_mult * pop_factor

        # Transform unit box into local (east, up, north) tangent space on the globe
        local_x = (box_verts[:, 0] * w) + (ox * pop_factor)
        local_y = box_verts[:, 1] * h
        local_z = (box_verts[:, 2] * w) + (oz * pop_factor)

        world_pts = (
            center
            + np.outer(local_x, east)
            + np.outer(local_y, up)
            + np.outer(local_z, north)
        )
        all_bldg_verts.append(world_pts)
        all_bldg_faces.append(box_faces + vert_offset)
        vert_offset += len(box_verts)

buildings_mesh = trimesh.Trimesh(
    vertices=np.vstack(all_bldg_verts),
    faces=np.vstack(all_bldg_faces),
    process=False
)
buildings_mesh.visual.vertex_colors = np.tile(BUILDING_COLOR_RGBA, (len(buildings_mesh.vertices), 1))

# Export combined scene meshes to temporary GLB
scene_export = trimesh.Scene()
scene_export.add_geometry(earth_mesh, node_name="EARTH_TERRAIN", geom_name="EARTH_TERRAIN")
scene_export.add_geometry(buildings_mesh, node_name="CITIES_BUILDINGS", geom_name="CITIES_BUILDINGS")

temp_glb = "_temp_earth.glb"
scene_export.export(temp_glb)


# ==========================================
# 4. INJECT AIRPORT & CITY PLACEHOLDER NODES
# ==========================================
print(f"Reading airports from {AIRPORTS_CSV}...")
airports = []
with open(AIRPORTS_CSV, newline="", encoding="utf-8") as f:
    for row in csv.DictReader(f):
        if row.get("type") not in ALLOWED_AIRPORT_TYPES:
            continue
        if not row.get("latitude_deg") or not row.get("longitude_deg"):
            continue

        icao = row.get("ident", "").strip()
        iata = row.get("iata_code", "").strip()
        code = iata if iata else icao

        airports.append({
            "node_name": f"APT_{code}",
            "icao": icao,
            "iata": iata,
            "name": row.get("name", "").strip(),
            "city": row.get("municipality", "").strip(),
            "country": row.get("iso_country", "").strip(),
            "lat": float(row["latitude_deg"]),
            "lon": float(row["longitude_deg"]),
            "elevation_ft": int(float(row["elevation_ft"])) if row.get("elevation_ft") else 0,
        })

print(f"Injecting {len(airports)} airport nodes and {len(cities)} city nodes...")
gltf = GLTF2().load(temp_glb)
scene = gltf.scenes[gltf.scene]
if scene.nodes is None:
    scene.nodes = []

# A) Airport Nodes Group
airport_indices = []
for apt in airports:
    elev_norm = float(sample_elevation(np.array(apt["lat"]), np.array(apt["lon"])))
    r = GLOBE_RADIUS + (elev_norm * MAX_MOUNTAIN_H)
    px, py, pz = latlon_to_xyz(apt["lat"], apt["lon"], r)

    node = Node(
        name=apt["node_name"],
        translation=[float(px), float(py), float(pz)],
        extras={
            "type": "airport",
            "icao": apt["icao"],
            "iata": apt["iata"],
            "airport_name": apt["name"],
            "city": apt["city"],
"country": apt["country"],
"lat": apt["lat"],
"lon": apt["lon"],
"elevation_ft": apt["elevation_ft"],
}
)
gltf.nodes.append(node)
airport_indices.append(len(gltf.nodes) - 1)
gltf.nodes.append(Node(name="AIRPORTS_GROUP", children=airport_indices))
scene.nodes.append(len(gltf.nodes) - 1)

#B) City Nodes Group

city_indices = []
for city in cities:
    elev_norm = float(sample_elevation(np.array(city["lat"]), np.array(city["lon"])))
    r = GLOBE_RADIUS + (elev_norm * MAX_MOUNTAIN_H)
    px, py, pz = latlon_to_xyz(city["lat"], city["lon"], r)
    safe_name = city["name"].replace(" ", "")
node = Node(
name=f"CITY{safe_name}",
translation=[float(px), float(py), float(pz)],
extras={
"type": "city",
"city_name": city["name"],
"country": city["country"],
"population": city["pop"],
"lat": city["lat"],
"lon": city["lon"],
}
)
gltf.nodes.append(node)
city_indices.append(len(gltf.nodes) - 1)
gltf.nodes.append(Node(name="CITIES_GROUP", children=city_indices))
scene.nodes.append(len(gltf.nodes) - 1)
gltf.save(OUTPUT_GLB)
if os.path.exists(temp_glb):
    os.remove(temp_glb)
print(f"Done! Saved '{OUTPUT_GLB}' with terrain, 3D city buildings, {len(airports)} airports, and {len(cities)} cities.")