"""
Catch Staged Clip-Finding Engine.
Configured via models.yaml (Miner, Judge, Writer).
Stage 0: Feature extraction & sentence splitting
Stage 1: Candidate mining (3x target, diverse categories)
Stage 2: Boundary refinement (hook start, completed thoughts, word snap)
Stage 3: Rubric judge (weighted sub-scores, quote verification, tournament)
Stage 4: Selection (IoU dedup, category diversity <= 40%, MMR)
Stage 5: Title & Hook Line writing
"""
