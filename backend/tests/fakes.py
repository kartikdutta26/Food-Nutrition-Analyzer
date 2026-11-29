from copy import deepcopy
from io import BytesIO
from types import SimpleNamespace

from bson import ObjectId
from gridfs.errors import NoFile
from pymongo.errors import DuplicateKeyError, PyMongoError


class FakeCursor:
    def __init__(self, documents):
        self.documents = list(documents)

    def sort(self, key, direction):
        self.documents.sort(key=lambda item: item[key], reverse=direction < 0)
        return self

    def limit(self, count):
        self.documents = self.documents[:count]
        return self

    def __iter__(self):
        return iter(self.documents)


class FakeCollection:
    def __init__(self):
        self.documents = []
        self.indexes = []
        self.failure = None
        self.read_only = False

    def _raise_if_failed(self):
        if self.failure is not None:
            raise self.failure

    def _raise_if_read_only(self):
        if self.read_only:
            raise PyMongoError("simulated read-only collection")

    def create_index(self, *args, **kwargs):
        self._raise_if_failed()
        self._raise_if_read_only()
        self.indexes.append({"keys": deepcopy(args[0]), **deepcopy(kwargs)})
        return kwargs.get("name", "fake_index")

    def insert_one(self, document):
        self._raise_if_failed()
        self._raise_if_read_only()
        if any(item.get("_id") == document.get("_id") for item in self.documents):
            raise DuplicateKeyError("duplicate _id")
        self.documents.append(deepcopy(document))
        return SimpleNamespace(inserted_id=document["_id"])

    def _matches(self, document, query):
        for key, value in query.items():
            doc_val = document.get(key)
            if isinstance(value, dict):
                for op, op_val in value.items():
                    if op == "$gte":
                        if doc_val is None or not (doc_val >= op_val):
                            return False
                    elif op == "$lte":
                        if doc_val is None or not (doc_val <= op_val):
                            return False
                    elif op == "$gt":
                        if doc_val is None or not (doc_val > op_val):
                            return False
                    elif op == "$lt":
                        if doc_val is None or not (doc_val < op_val):
                            return False
                    elif op == "$ne":
                        if doc_val == op_val:
                            return False
                    elif op == "$in":
                        if doc_val not in op_val:
                            return False
                    elif doc_val != value:
                        return False
            elif doc_val != value:
                return False
        return True

    def find(self, query):
        self._raise_if_failed()
        found = [
            deepcopy(document)
            for document in self.documents
            if self._matches(document, query)
        ]
        return FakeCursor(found)

    def find_one(self, query):
        self._raise_if_failed()
        return next(
            (
                deepcopy(document)
                for document in self.documents
                if self._matches(document, query)
            ),
            None,
        )

    def find_one_and_update(self, query, update, upsert=False, return_document=None):
        self._raise_if_failed()
        self._raise_if_read_only()
        document = next(
            (
                item
                for item in self.documents
                if self._matches(item, query)
            ),
            None,
        )
        if document is None and upsert:
            document = deepcopy(update.get("$setOnInsert", {}))
            document.update(query)
            self.documents.append(document)
        if document is None:
            return None
        document.update(deepcopy(update.get("$set", {})))
        for key in update.get("$unset", {}):
            document.pop(key, None)
        return deepcopy(document)

    def update_one(self, query, update):
        self._raise_if_failed()
        self._raise_if_read_only()
        document = next(
            (item for item in self.documents if self._matches(item, query)),
            None,
        )
        if document is None:
            return SimpleNamespace(matched_count=0, modified_count=0)
        before = deepcopy(document)
        document.update(deepcopy(update.get("$set", {})))
        for key in update.get("$unset", {}):
            document.pop(key, None)
        return SimpleNamespace(matched_count=1, modified_count=int(document != before))

    def replace_one(self, query, replacement):
        self._raise_if_failed()
        self._raise_if_read_only()
        for index, document in enumerate(self.documents):
            if self._matches(document, query):
                self.documents[index] = deepcopy(replacement)
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    def delete_one(self, query):
        self._raise_if_failed()
        self._raise_if_read_only()
        for index, document in enumerate(self.documents):
            if self._matches(document, query):
                del self.documents[index]
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)

    def delete_many(self, query):
        self._raise_if_failed()
        self._raise_if_read_only()
        before = len(self.documents)
        self.documents = [
            document for document in self.documents
            if not self._matches(document, query)
        ]
        return SimpleNamespace(deleted_count=before - len(self.documents))

    def update_many(self, query, update):
        self._raise_if_failed()
        self._raise_if_read_only()
        modified_count = 0
        for document in self.documents:
            if self._matches(document, query):
                for key in update.get("$unset", {}):
                    document.pop(key, None)
                document.update(deepcopy(update.get("$set", {})))
                modified_count += 1
        return SimpleNamespace(modified_count=modified_count)


class FakeDatabase:
    def __init__(self):
        self.collections = {}

    def __getitem__(self, name):
        return self.collections.setdefault(name, FakeCollection())


class FakeGridOut:
    def __init__(self, file_id, content, filename, metadata):
        self._id = file_id
        self._stream = BytesIO(content)
        self.filename = filename
        self.metadata = deepcopy(metadata)
        self.length = len(content)
        self.closed = False

    def read(self, size=-1):
        return self._stream.read(size)

    def close(self):
        self.closed = True
        self._stream.close()


class FakeGridFSBucket:
    def __init__(self):
        self.files = {}
        self.fail_upload = False
        self.fail_delete = False

    def upload_from_stream(self, filename, source, metadata=None):
        if self.fail_upload:
            raise PyMongoError("simulated GridFS upload failure")
        file_id = ObjectId()
        self.files[file_id] = {
            "filename": filename,
            "content": bytes(source),
            "metadata": deepcopy(metadata or {}),
        }
        return file_id

    def open_download_stream(self, file_id):
        entry = self.files.get(file_id)
        if entry is None:
            raise NoFile(f"no file with id {file_id}")
        return FakeGridOut(file_id, entry["content"], entry["filename"], entry["metadata"])

    def delete(self, file_id):
        if self.fail_delete:
            raise PyMongoError("simulated GridFS delete failure")
        if file_id not in self.files:
            raise NoFile(f"no file with id {file_id}")
        del self.files[file_id]

    def find(self, filter=None):
        return [
            FakeGridOut(file_id, entry["content"], entry["filename"], entry["metadata"])
            for file_id, entry in self.files.items()
        ]


class FakeMongoClient:
    def __init__(self):
        self.fail_ping = False
        self.admin = self

    def command(self, command):
        if self.fail_ping:
            raise PyMongoError("simulated database outage")
        return {"ok": 1}
