"""Data lookup for one-piece-lineage: which characters appear in each One Piece anime episode.

Sources: the One Piece Wiki (MediaWiki API) and the TVmaze API. `fetch` fills
data/cache slowly and politely; `build` turns the cache into data/out offline.
The visualisation layer should read data/out only.
"""

__version__ = "0.1.0"
